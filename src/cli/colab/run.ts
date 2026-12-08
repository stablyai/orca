import { errnoCodeOrUnknown } from '../../shared/errors/errno-code'
import { readRun, runLog, saveRun, type ColabRun, type RunPhase } from '../../shared/colab/history'
import { withColabAccount } from '../../shared/colab/accounts'
import { withColab, type Colab } from '../../shared/colab/colab-client'
import { inputFile, workspacePath } from '../../shared/colab/workspace-files'
import { existsSync, watch, watchFile, unwatchFile, type FSWatcher } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import lockfile from 'proper-lockfile'

type Run = {
  workspace: string
  credentials: string
  email: string
  outputs: string[]
}

export type Plan = {
  root: string
  scripts: string[]
  uploads: string[]
  requirements?: string
  outputs: string[]
  gpu: string
}

async function collect(
  cli: Colab,
  session: string,
  run: Run,
  saved: (name: string, relative: string) => Promise<void>
) {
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
      await saved(relative, path.relative(run.workspace, final))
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
  let record: ColabRun | undefined
  const output = runLog(base, id)
  async function phase(next: RunPhase) {
    if (record) {
      record.phase = next
      await saveRun(base, record)
    }
  }
  async function runWorkload(cli: Colab, run: Run) {
    await phase('uploading')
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
    let previousParent = '.'
    for (const [index, file] of files.entries()) {
      await phase(index === 0 ? 'training' : 'evaluating')
      const script = workspacePath(plan.scripts[index])
      const parent = path.posix.dirname(script)
      if (parent !== previousParent) {
        previousParent = parent
        // colab exec sends the source to the same kernel, whose working directory is /content.
        const encoded = Buffer.from(parent).toString('base64')
        await cli(['exec', '-s', id], {
          input: `import base64, os, sys
if getattr(sys, '_orca_script_dir', None) in sys.path:
    sys.path.remove(sys._orca_script_dir)
sys._orca_script_dir = os.path.normpath(os.path.join('/content', base64.b64decode('${encoded}').decode()))
sys.path.insert(0, sys._orca_script_dir)
`
        })
      }
      let entry = file
      if (script.endsWith('.ipynb')) {
        // Colab writes a sibling output notebook; give it a fresh workspace directory.
        const destination = await mkdtemp(path.join(plan.root, 'colab-notebook-'))
        entry = path.join(destination, path.posix.basename(script))
        await copyFile(file, entry)
        console.log(`Notebook output directory: ${destination}`)
      } else if (file.endsWith('.ipynb')) {
        entry = path.join(dir, 'entry.py')
        await copyFile(file, entry)
      }
      await cli(['exec', '-s', id, '--timeout', '0', '-f', entry], {
        onOutput: output.append
      })
    }
    await phase('downloading')
    await collect(cli, id, run, async (name, relative) => {
      if (record) {
        record.artifacts[name] = relative
        await saveRun(base, record)
      }
    })
  }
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
      const now = new Date().toISOString()
      record = {
        id,
        workspace: plan.root,
        email,
        hardware: plan.gpu || 'CPU',
        scripts: plan.scripts,
        outputs,
        artifacts: Object.create(null),
        phase: 'provisioning',
        startedAt: now,
        updatedAt: now
      }
      await saveRun(base, record)
      retain = true
      await cli(['new', '-s', id, ...(plan.gpu ? ['--gpu', plan.gpu] : [])])
      const controller = new AbortController()
      const stopFile = path.join(dir, 'stop-requested')
      const checkStop = () => {
        if (existsSync(stopFile)) {
          controller.abort()
        }
      }
      let watcher: FSWatcher | undefined
      const pollStopFile = () =>
        watchFile(stopFile, { persistent: false, interval: 500 }, checkStop)
      try {
        watcher = watch(dir, { persistent: false }, checkStop)
        watcher.once('error', pollStopFile)
      } catch {
        // Some workspace hosts keep profile data on filesystems without native watch support.
        pollStopFile()
      }
      const execute: Colab = (args, options) => cli(args, { ...options, signal: controller.signal })
      try {
        checkStop()
        controller.signal.throwIfAborted()
        await runWorkload(execute, run)
      } catch (error) {
        if (!controller.signal.aborted) {
          throw error
        }
      } finally {
        watcher?.removeListener('error', pollStopFile)
        watcher?.close()
        unwatchFile(stopFile, checkStop)
      }
      await phase('releasing')
      await cli(['stop', '-s', id])
      retain = false
      await phase(controller.signal.aborted ? 'stopped' : 'completed')
    })
  } catch (error) {
    if (retain) {
      await phase('interrupted')
    }
    throw error
  } finally {
    if (record) {
      await output.flush()
    }
    try {
      if (!retain) {
        await rm(dir, { recursive: true, force: true })
      }
    } finally {
      await unlock()
    }
  }
}

function verifyRunAccount(run: Run, email: string) {
  if (email.toLowerCase() !== run.email.toLowerCase()) {
    throw new Error(`Restore credentials for ${run.email} to manage this run.`)
  }
}

export async function finishRun(base: string, id: string, recover: boolean) {
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id)) {
    throw new Error('Invalid Colab run ID.')
  }
  const dir = path.join(base, id)
  // The owner alone releases a live VM. Recovery still needs uninterrupted ownership.
  async function acquire() {
    try {
      return await lockfile.lock(dir, { realpath: false })
    } catch (error) {
      if (recover || errnoCodeOrUnknown(error) !== 'ELOCKED') {
        throw error
      }
      try {
        const run: Run = JSON.parse(await readFile(path.join(dir, 'run.json'), 'utf8'))
        await withColabAccount(base, run.credentials, async (_, email) => {
          verifyRunAccount(run, email)
          await writeFile(path.join(dir, 'stop-requested'), '', { flag: 'a', mode: 0o600 })
        })
      } catch (writeError) {
        if (errnoCodeOrUnknown(writeError) !== 'ENOENT' || existsSync(path.join(dir, 'run.json'))) {
          throw writeError
        }
      }
      console.log(`Stop requested for ${id}. Waiting for the runtime to be released.`)
      return lockfile.lock(dir, {
        realpath: false,
        retries: { retries: 240, factor: 1, minTimeout: 250, maxTimeout: 250 }
      })
    }
  }
  const unlock = await acquire()
  let stopped = false
  try {
    if (!recover && !existsSync(path.join(dir, 'run.json'))) {
      const prior = await readRun(base, id)
      if (prior.phase === 'stopped' || prior.phase === 'completed') {
        return
      }
    }
    const run: Run = JSON.parse(await readFile(path.join(dir, 'run.json'), 'utf8'))
    await withColab(run.credentials, path.join(dir, 'sessions.json'), async (cli, email) => {
      verifyRunAccount(run, email)
      const previous = await readRun(base, id).catch((e: NodeJS.ErrnoException) => {
        if (e.code === 'ENOENT') {
          return undefined
        }
        throw e
      })
      if (recover) {
        await collect(cli, id, run, async (name, relative) => {
          if (previous) {
            previous.artifacts = { ...previous.artifacts, [name]: relative }
            await saveRun(base, previous)
          }
        })
      }
      await cli(['stop', '-s', id])
      stopped = true
      if (previous) {
        previous.phase = 'stopped'
        await saveRun(base, previous)
      }
    })
  } finally {
    try {
      if (stopped) {
        await rm(dir, { recursive: true, force: true })
      }
    } finally {
      await unlock()
    }
  }
}
