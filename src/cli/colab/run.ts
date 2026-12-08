import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile
} from 'node:fs/promises'
import path from 'node:path'
import lockfile from 'proper-lockfile'

type Run = {
  workspace: string
  credentials: string
  email: string
  outputs: string[]
}

type Colab = (args: string[], options?: { capture?: boolean; input?: string }) => Promise<string>

export function workspacePath(value: string): string {
  const parts = value.replaceAll('\\', '/').split('/')
  if (
    parts.some(
      (p) =>
        !p ||
        p === '.' ||
        p === '..' ||
        /[<>:"|?*\p{Cc}]/u.test(p) ||
        /[. ]$/.test(p) ||
        /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p)
    )
  ) {
    throw new Error(`Expected a relative workspace file path: ${value}`)
  }
  return parts.join('/')
}

export async function inputFile(root: string, relative: string): Promise<string> {
  const file = await realpath(path.join(root, workspacePath(relative)))
  const rel = path.relative(root, file)
  if (path.isAbsolute(rel) || rel.startsWith(`..${path.sep}`) || !(await stat(file)).isFile()) {
    throw new Error(`File must be inside the workspace: ${relative}`)
  }
  return file
}

export async function withColab<T>(
  credentials: string,
  config: string,
  execute: (cli: Colab, email: string) => Promise<T>
): Promise<T> {
  const adc = JSON.parse(await readFile(credentials, 'utf8'))
  if (
    adc.type !== 'authorized_user' ||
    ![adc.client_id, adc.client_secret, adc.refresh_token].every(
      (s) => typeof s === 'string' && s.length
    )
  ) {
    throw new Error('Select a Google user Application Default Credentials file.')
  }
  // The selected file can change during a run. Give every child the same private user credential.
  const snapshot = path.join(path.dirname(config), 'active-adc.json')
  try {
    await rm(snapshot, { force: true })
    await writeFile(
      snapshot,
      JSON.stringify({
        type: 'authorized_user',
        client_id: adc.client_id,
        client_secret: adc.client_secret,
        refresh_token: adc.refresh_token
      }),
      { mode: 0o600, flag: 'wx' }
    )
    const cli: Colab = (args, { capture = false, input } = {}) =>
      new Promise((resolve, reject) => {
        const child = spawn('colab', ['--auth', 'adc', '--config', config, ...args], {
          env: { ...process.env, GOOGLE_APPLICATION_CREDENTIALS: snapshot, PYTHONUNBUFFERED: '1' },
          stdio: [input === undefined ? 'ignore' : 'pipe', capture ? 'pipe' : 'inherit', 'inherit']
        })
        let output = ''
        child.stdout?.setEncoding('utf8').on('data', (s: string) => {
          output += s
        })
        child.on('error', reject)
        child.on('close', (code, signal) => {
          if (code === 0) {
            resolve(output)
          } else {
            reject(new Error(`colab ${args[0]} failed (${signal ?? code}).`))
          }
        })
        child.stdin?.on('error', reject)
        child.stdin?.end(input)
      })
    const identity = await cli(['whoami'], { capture: true })
    const email = /^Email:\s*([^\s<>]+@[^\s<>]+)[ \t]*\r?$/m.exec(identity)?.[1]
    if (!email) {
      throw new Error('Colab could not verify the signed-in email.')
    }
    return await execute(cli, email)
  } finally {
    await rm(snapshot, { force: true })
  }
}

export type Plan = {
  root: string
  scripts: string[]
  uploads: string[]
  requirements?: string
  outputs: string[]
  gpu: string
}

async function collect(cli: Colab, session: string, run: Run) {
  if (!run.outputs.length) {
    return
  }
  const directory = await mkdtemp(path.join(run.workspace, 'colab-results-'))
  console.log(`Saving outputs in ${directory}`)
  for (const output of run.outputs) {
    const relative = workspacePath(output)
    const final = path.join(directory, relative)
    await mkdir(path.dirname(final), { recursive: true })
    const partial = path.join(directory, `${randomUUID()}.partial`)
    try {
      await cli(['download', '-s', session, '--', `content/${relative}`, partial])
      await rename(partial, final)
    } finally {
      await rm(partial, { force: true })
    }
  }
}

export async function startRun(
  base: string,
  credentials: string,
  plan: Plan,
  confirm: (email: string) => Promise<boolean>
) {
  const id = randomUUID()
  const dir = path.join(base, id)
  const files = await Promise.all(plan.scripts.map((s) => inputFile(plan.root, s)))
  const uploads = await Promise.all(
    plan.uploads.map(async (s) => ({ name: workspacePath(s), file: await inputFile(plan.root, s) }))
  )
  const req = plan.requirements ? await inputFile(plan.root, plan.requirements) : undefined
  const outputs = [...new Set(plan.outputs.map(workspacePath))]
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const unlock = await lockfile.lock(dir)
  let retain = false
  try {
    await withColab(credentials, path.join(dir, 'sessions.json'), async (cli, email) => {
      if (!(await confirm(email))) {
        return
      }
      const run: Run = { workspace: plan.root, credentials, email, outputs }
      await writeFile(path.join(dir, 'run.json'), JSON.stringify(run), { flag: 'wx', mode: 0o600 })
      console.log(
        `Session ${id} · ${email}\nRecover outputs: orca colab recover ${id}\nStop runtime: orca colab stop ${id}`
      )
      retain = true
      await cli(['new', '-s', id, ...(plan.gpu ? ['--gpu', plan.gpu] : [])])
      const parents = [
        ...new Set(uploads.map(({ name }) => path.posix.dirname(name)).filter((p) => p !== '.'))
      ]
      if (parents.length) {
        const data = Buffer.from(JSON.stringify(parents)).toString('base64')
        await cli(['exec', '-s', id], {
          input: `import base64, json, pathlib\nfor p in json.loads(base64.b64decode('${data}')):\n    pathlib.Path('/content', p).mkdir(parents=True, exist_ok=True)\n`
        })
      }
      for (const { file, name } of uploads) {
        await cli(['upload', '-s', id, '--', file, `content/${name}`])
      }
      if (req) {
        // Use a fixed remote name for requirements irrespective of the source filename.
        await cli(['upload', '-s', id, '--', req, 'content/.orca-requirements.txt'])
        await cli(['exec', '-s', id, '--timeout', '0'], {
          input:
            "import subprocess, sys\nsubprocess.check_call([sys.executable, '-m', 'pip', 'install', '-r', '/content/.orca-requirements.txt'])\n"
        })
      }
      for (const file of files) {
        let entry = file
        if (file.endsWith('.ipynb')) {
          // Colab writes a sibling output notebook; give it a fresh workspace directory.
          const destination = await mkdtemp(path.join(plan.root, 'colab-notebook-'))
          entry = path.join(destination, path.basename(file))
          await copyFile(file, entry)
          console.log(`Notebook output directory: ${destination}`)
        }
        await cli(['exec', '-s', id, '--timeout', '0', '-f', entry])
      }
      await collect(cli, id, run)
      await cli(['stop', '-s', id])
      retain = false
    })
  } finally {
    await unlock()
    if (!retain) {
      await rm(dir, { recursive: true, force: true })
    }
  }
}

export async function finishRun(base: string, id: string, recover: boolean) {
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id)) {
    throw new Error('Invalid Colab run ID.')
  }
  const dir = path.join(base, id)
  const unlock = await lockfile.lock(dir)
  let stopped = false
  try {
    const run: Run = JSON.parse(await readFile(path.join(dir, 'run.json'), 'utf8'))
    await withColab(run.credentials, path.join(dir, 'sessions.json'), async (cli, email) => {
      if (email.toLowerCase() !== run.email.toLowerCase()) {
        throw new Error(`Restore credentials for ${run.email} to manage this run.`)
      }
      if (recover) {
        await collect(cli, id, run)
      }
      await cli(['stop', '-s', id])
      stopped = true
    })
  } finally {
    await unlock()
    if (stopped) {
      await rm(dir, { recursive: true, force: true })
    }
  }
}
