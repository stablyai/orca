import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import type * as FsPromises from 'node:fs/promises'
import { hostname, tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as ManagedHookOwnerIdentity from '../agent-hooks/installation/locking/managed-hook-owner-identity'
import { withAcpSessionOpen } from '../acp/launch/acp-instructions'
import { acpInstructionsWithVisuals } from '../acp/launch/acp-visuals-instructions'
import { GAJAE_CODE_LAUNCH_SPEC } from './gajae-code-acp-launch-spec'
import { placeGajaeCodeOpeningRule } from './gajae-code-opening-rule'

const ownerIdentity = vi.hoisted(() => ({ byPid: new Map<number, string | null | undefined>() }))
vi.mock(
  '../agent-hooks/installation/locking/managed-hook-owner-identity',
  async (importOriginal) => {
    const actual = await importOriginal<typeof ManagedHookOwnerIdentity>()
    return {
      ...actual,
      readManagedHookProcessIdentity: async (pid: number) =>
        ownerIdentity.byPid.has(pid)
          ? ownerIdentity.byPid.get(pid)
          : actual.readManagedHookProcessIdentity(pid)
    }
  }
)

const tsxLoader = pathToFileURL(
  createRequire(new URL('../../packages/process-host/package.json', import.meta.url)).resolve('tsx')
).href
let stuckRule: string | null = null
type InspectionOperation = 'readFile' | 'lstat' | 'readdir'
let inspectionError: { operation: InspectionOperation; path: string } | undefined
function failInspection(operation: InspectionOperation, path: unknown): void {
  if (inspectionError?.operation === operation && inspectionError.path === String(path)) {
    throw Object.assign(new Error('Synthetic inspection failure'), { code: 'EBUSY' })
  }
}
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  return {
    ...actual,
    readFile: async (...args: Parameters<typeof actual.readFile>) => {
      failInspection('readFile', args[0])
      return actual.readFile(...args)
    },
    lstat: async (...args: Parameters<typeof actual.lstat>) => {
      failInspection('lstat', args[0])
      return actual.lstat(...args)
    },
    readdir: async (...args: Parameters<typeof actual.readdir>) => {
      failInspection('readdir', args[0])
      return actual.readdir(...args)
    },
    rm: async (...args: Parameters<typeof actual.rm>) => {
      if (stuckRule !== null && String(args[0]) === stuckRule) {
        throw Object.assign(new Error(`EBUSY: resource busy or locked, rm '${stuckRule}'`), {
          code: 'EBUSY'
        })
      }
      return actual.rm(...args)
    }
  }
})

// A user's file may hold Orca's old marker text as an example.
const USER = Buffer.from('# 규칙\r\n<!-- orca:begin -->\nexample\n<!-- orca:end -->\nno newline')

let cwd: string
let rules: string
let testHome: string
beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), 'gjc-rule-'))
  rules = join(cwd, '.gjc', 'rules')
  testHome = await mkdtemp(join(tmpdir(), 'gjc-rule-home-'))
  vi.stubEnv('HOME', testHome)
  vi.stubEnv('USERPROFILE', testHome)
})
afterEach(async () => {
  stuckRule = null
  inspectionError = undefined
  ownerIdentity.byPid.clear()
  vi.unstubAllEnvs()
  await Promise.all([
    rm(cwd, { recursive: true, force: true }),
    rm(testHome, { recursive: true, force: true })
  ])
})

const placed = async (): Promise<string[]> => {
  const names = await readdir(rules).catch(() => [])
  return Promise.all(names.map((name) => readFile(join(rules, name), 'utf8')))
}

async function leaveAbandonedRule(): Promise<void> {
  const undo = await placeGajaeCodeOpeningRule(cwd, 'stale')
  const files = await Promise.all(
    (await readdir(rules)).map(async (name) => [name, await readFile(join(rules, name))] as const)
  )
  await undo()
  await mkdir(rules, { recursive: true })
  await Promise.all(files.map(([name, bytes]) => writeFile(join(rules, name), bytes)))
}

describe('placeGajaeCodeOpeningRule', () => {
  it("never touches the user's AGENTS.md and leaves the folder as it was", async () => {
    const file = join(cwd, '.gjc', 'AGENTS.md')
    await mkdir(join(cwd, '.gjc'))
    await writeFile(file, USER)
    await chmod(file, 0o640)
    const { mode } = await stat(file)
    for (const text of ['Be brief.', '']) {
      const undo = await placeGajaeCodeOpeningRule(cwd, text)
      expect((await placed()).every((rule) => rule.includes('Be brief.'))).toBe(true)
      expect((await placed()).length > 0).toBe(text !== '')
      expect((await readFile(file)).equals(USER)).toBe(true)
      await undo()
      expect((await readFile(file)).equals(USER)).toBe(true)
      expect((await stat(file)).mode).toBe(mode)
      expect(await readdir(join(cwd, '.gjc'))).toEqual(['AGENTS.md'])
    }
  })

  it('opens in one folder take turns, so no chat reads the rule of another', async () => {
    const undo = await placeGajaeCodeOpeningRule(cwd, 'first')
    const seen = new Map<string, string[]>()
    const later = ['', 'third'].map(async (text) => {
      const undoLater = await placeGajaeCodeOpeningRule(cwd, text)
      seen.set(text, await placed())
      await undoLater()
    })
    // Another folder's open runs the same steps to the end while these two wait.
    const elsewhere = await mkdtemp(join(tmpdir(), 'gjc-rule-'))
    await (
      await placeGajaeCodeOpeningRule(elsewhere, 'other')
    )()
    await rm(elsewhere, { recursive: true })
    expect(seen.size).toBe(0)
    await undo()
    await Promise.all(later)
    expect(seen.get('')).toEqual([])
    expect(seen.get('third')?.every((rule) => rule.includes('third'))).toBe(true)
  })

  it('restores the inspectable rule but refuses an open on the other until it can be inspected', async () => {
    const undo = await placeGajaeCodeOpeningRule(cwd, 'private first open')
    const [unreadable] = await readdir(rules)
    inspectionError = { operation: 'lstat', path: join(rules, unreadable!) }
    await expect(undo()).rejects.toThrow(/could not restore the temporary rule/)
    expect(await readdir(rules)).toEqual([unreadable])
    await expect(placeGajaeCodeOpeningRule(cwd, '')).rejects.toThrow(/could not be removed/)
    inspectionError = undefined
    await (
      await placeGajaeCodeOpeningRule(cwd, '')
    )()
    expect(await placed()).toEqual([])
  })

  it('refuses to open when the shared lock root cannot be created', async () => {
    await mkdir(join(testHome, '.orca', 'locks'), { recursive: true })
    await writeFile(join(testHome, '.orca', 'locks', 'gjc-open'), 'not a directory')
    await expect(placeGajaeCodeOpeningRule(cwd, '')).rejects.toThrow(
      /could not reserve its temporary rules/
    )
  })

  it('refuses another open while an unchanged temporary rule cannot be removed', async () => {
    await leaveAbandonedRule()
    expect((await placed()).every((rule) => rule.includes('stale'))).toBe(true)
    const [leftover] = await readdir(rules)
    stuckRule = join(rules, leftover!)
    await expect(placeGajaeCodeOpeningRule(cwd, '')).rejects.toThrow(/temporary rule/)
  })

  it.each(['readFile', 'lstat', 'readdir'] as const)(
    'refuses another open when an abandoned rule cannot be inspected via %s',
    async (operation) => {
      await leaveAbandonedRule()
      const [leftover] = await readdir(rules)
      inspectionError = {
        operation,
        path: operation === 'readdir' ? rules : join(rules, leftover!)
      }
      await expect(placeGajaeCodeOpeningRule(cwd, '')).rejects.toThrow(/temporary rule/)
      inspectionError = undefined
      await (
        await placeGajaeCodeOpeningRule(cwd, '')
      )()
      expect(await placed()).toEqual([])
    }
  )

  it("removes a crashed open's rule, but keeps one the user edited", async () => {
    await leaveAbandonedRule()
    const [edited] = await readdir(rules)
    await writeFile(join(rules, edited!), 'mine')
    await (
      await placeGajaeCodeOpeningRule(cwd, '')
    )()
    expect(await placed()).toEqual(['mine'])
  })

  it('refuses the visuals path for a Gajae Code chat without instructions while a leftover rule stays', async () => {
    await leaveAbandonedRule()
    const [leftover] = await readdir(rules)
    stuckRule = join(rules, leftover!)
    const warn = vi.fn()
    const { launch } = await acpInstructionsWithVisuals(
      GAJAE_CODE_LAUNCH_SPEC,
      { dataDirectory: join(cwd, 'data'), logger: { warn, error: () => undefined } },
      { sessionId: 's1', text: null, env: {}, cwd, version: null },
      {
        folder: join(cwd, 'visuals'),
        skill: { pluginDir: join(cwd, 'plugin'), skillsRoot: join(cwd, 'skills') }
      }
    )
    expect(launch?.aroundSessionOpen).toBeDefined()
    const open = vi.fn(async () => 'opened')
    await expect(withAcpSessionOpen(launch!, cwd, open)).rejects.toThrow(
      /temporary rule .* could not be removed/
    )
    expect(open).not.toHaveBeenCalled()
    expect(warn).not.toHaveBeenCalled()
  })

  it('does not treat a reused PID as the rule owner, but keeps an inconclusive owner live', async () => {
    const host = createHash('sha256').update(hostname()).digest('hex').slice(0, 8)
    const pid = process.ppid
    ownerIdentity.byPid.set(pid, 'live-identity')
    const token = createHash('sha256').update('different-identity').digest('hex').slice(0, 16)
    const plant = async (ownerToken: string) => {
      const bytes = `---\ndescription: Orca's standing instructions for this chat\nalwaysApply: true\n---\nstale\n`
      const hash = createHash('sha256').update(bytes).digest('hex').slice(0, 32)
      await mkdir(rules, { recursive: true })
      await writeFile(
        join(
          rules,
          `orca-standing-instructions-${hash}-${host}-${pid}-0-${ownerToken}-${randomUUID()}.md`
        ),
        bytes
      )
    }
    await plant(token)
    await (
      await placeGajaeCodeOpeningRule(cwd, '')
    )()
    expect(await placed()).toEqual([])

    const liveToken = createHash('sha256').update('live-identity').digest('hex').slice(0, 16)
    await plant(liveToken)
    await expect(placeGajaeCodeOpeningRule(cwd, '')).rejects.toThrow(/still in use/)
    ownerIdentity.byPid.set(pid, undefined)
    await expect(placeGajaeCodeOpeningRule(cwd, '')).rejects.toThrow(/still in use/)
  })

  it('opens the visuals path for a Gajae Code chat without instructions when placing its rule otherwise fails', async () => {
    await mkdir(join(cwd, '.gjc'))
    await writeFile(rules, 'not a folder')
    const warn = vi.fn()
    const { launch } = await acpInstructionsWithVisuals(
      GAJAE_CODE_LAUNCH_SPEC,
      { dataDirectory: join(cwd, 'data'), logger: { warn, error: () => undefined } },
      { sessionId: 's2', text: null, env: {}, cwd, version: null },
      {
        folder: join(cwd, 'visuals'),
        skill: { pluginDir: join(cwd, 'plugin'), skillsRoot: join(cwd, 'skills') }
      }
    )
    expect(launch?.aroundSessionOpen).toBeDefined()
    const open = vi.fn(async () => 'opened')
    await expect(withAcpSessionOpen(launch!, cwd, open)).resolves.toBe('opened')
    expect(open).toHaveBeenCalledOnce()
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('cannot place the visuals instructions'),
      expect.objectContaining({ sessionId: 's2' })
    )
  })

  async function createTwoProcessFixture() {
    const base = await mkdtemp(join(tmpdir(), 'gjc-rule-two-proc-'))
    const home = join(base, 'home')
    const tmpA = join(base, 'tmpA')
    const tmpB = join(base, 'tmpB')
    const workspace = join(base, 'workspace')
    const worker = join(base, 'worker.ts')
    await Promise.all([
      mkdir(home, { recursive: true }),
      mkdir(tmpA, { recursive: true }),
      mkdir(tmpB, { recursive: true }),
      mkdir(join(workspace, '.gjc'), { recursive: true })
    ])
    const agentsMd = join(workspace, '.gjc', 'AGENTS.md')
    await writeFile(agentsMd, USER)
    const moduleUrl = pathToFileURL(join(__dirname, 'gajae-code-opening-rule.ts')).href
    await writeFile(
      worker,
      [
        `import fs from 'node:fs'`,
        `import { syncBuiltinESMExports } from 'node:module'`,
        `import { join } from 'node:path'`,
        `import { createInterface } from 'node:readline'`,
        `const [role, dir] = process.argv.slice(2)`,
        `if (role === 'B-fail') {`,
        `  process.exit(1)`,
        `}`,
        `if (role === 'B') {`,
        `  const realMkdir = fs.promises.mkdir`,
        `  let contended = false`,
        `  fs.promises.mkdir = (async (...args: Parameters<typeof realMkdir>) => {`,
        `    try {`,
        `      return await realMkdir(...args)`,
        `    } catch (err) {`,
        `      const code = err && typeof err === 'object' && 'code' in err ? err.code : undefined`,
        `      if (!contended && (code === 'EEXIST' || (process.platform === 'win32' && code === 'EPERM')) && String(args[0]).endsWith('.lock')) {`,
        `        contended = true`,
        `        process.stdout.write('B:CONTENDED\\n')`,
        `      }`,
        `      throw err`,
        `    }`,
        `  }) as typeof realMkdir`,
        `  syncBuiltinESMExports()`,
        `}`,
        `async function main() {`,
        `  const { placeGajaeCodeOpeningRule } = await import(${JSON.stringify(moduleUrl)})`,
        `  if (role === 'A') {`,
        `    const undo = await placeGajaeCodeOpeningRule(dir, 'PRIVATE_RULE_PROCESS_A')`,
        `    process.stdout.write('A:LOCKED\\n')`,
        `    if (!process.stdin.readableEnded) {`,
        `      const lines = createInterface({ input: process.stdin })`,
        `      await new Promise<void>((resolve) => {`,
        `        let done = false`,
        `        const finish = () => {`,
        `          if (done) return`,
        `          done = true`,
        `          lines.close()`,
        `          resolve()`,
        `        }`,
        `        lines.once('line', finish)`,
        `        lines.once('close', finish)`,
        `      })`,
        `    }`,
        `    await undo()`,
        `    process.stdout.write('A:DONE\\n')`,
        `  } else {`,
        `    const undo = await placeGajaeCodeOpeningRule(dir, '')`,
        `    const rulesDir = join(dir, '.gjc', 'rules')`,
        `    const files = fs.existsSync(rulesDir) ? fs.readdirSync(rulesDir) : []`,
        `    const contents = files.map((f) => fs.readFileSync(join(rulesDir, f), 'utf8'))`,
        `    await undo()`,
        `    process.stdout.write('B:OPENED:' + JSON.stringify({ files, contents }) + '\\n')`,
        `  }`,
        `}`,
        `main().catch((err) => { console.error(err); process.exit(1) })`
      ].join('\n')
    )
    const spawned: { child: ReturnType<typeof spawn>; exited: Promise<number | null> }[] = []
    const runChild = (role: 'A' | 'B' | 'B-fail', tempDir: string) => {
      const child = spawn(process.execPath, ['--import', tsxLoader, worker, role, workspace], {
        cwd: process.cwd(),
        env: {
          ...process.env,
          HOME: home,
          USERPROFILE: home,
          TMPDIR: tempDir,
          TEMP: tempDir,
          TMP: tempDir
        },
        stdio: ['pipe', 'pipe', 'pipe']
      })
      const lines: string[] = []
      const waiters: { expected: string; resolve: () => void }[] = []
      let stderr = ''
      const rl = createInterface({ input: child.stdout })
      rl.on('line', (line) => {
        lines.push(line)
        for (let i = waiters.length - 1; i >= 0; i--) {
          if (waiters[i]!.expected === line) {
            waiters.splice(i, 1)[0]!.resolve()
          }
        }
      })
      child.stderr.on('data', (chunk) => {
        stderr += String(chunk)
      })
      const exited = new Promise<number | null>((resolve) => {
        child.on('close', (code) => {
          rl.close()
          resolve(code)
        })
      })
      spawned.push({ child, exited })
      const waitForLine = (expected: string): Promise<void> => {
        if (lines.includes(expected)) {
          return Promise.resolve()
        }
        return new Promise<void>((resolve, reject) => {
          waiters.push({ expected, resolve })
          void exited.then((code) => {
            const index = waiters.findIndex((w) => w.resolve === resolve)
            if (index !== -1) {
              waiters.splice(index, 1)
              reject(
                new Error(
                  `Child ${role} exited (${String(code)}) before emitting ${expected}; lines=${JSON.stringify(lines)} stderr=${stderr.trim()}`
                )
              )
            }
          })
        })
      }
      return {
        child,
        exited,
        waitForLine,
        output: () => ({ lines: [...lines], stderr: stderr.trim() })
      }
    }
    const settleChildren = async () => {
      for (const proc of spawned) {
        if (proc.child.exitCode === null && proc.child.signalCode === null) {
          proc.child.stdin?.end()
        }
      }
      await Promise.allSettled(spawned.map((proc) => proc.exited))
    }
    const cleanup = async () => {
      await settleChildren()
      await rm(base, { recursive: true, force: true })
    }
    return { home, tmpA, tmpB, workspace, agentsMd, runChild, settleChildren, cleanup }
  }

  it('serializes cooperating processes opening the same workspace under different TMPDIR values', async () => {
    const fixture = await createTwoProcessFixture()
    try {
      const procA = fixture.runChild('A', fixture.tmpA)
      await procA.waitForLine('A:LOCKED')
      const procB = fixture.runChild('B', fixture.tmpB)
      // Deterministically wait until Process B hits EEXIST on Process A's shared user-home lock.
      await procB.waitForLine('B:CONTENDED')
      expect(procB.output().lines).toEqual(['B:CONTENDED'])
      procA.child.stdin.end('RELEASE\n')
      const [codeA, codeB] = await Promise.all([procA.exited, procB.exited])
      expect({ codeA, ...procA.output() }).toEqual({
        codeA: 0,
        lines: ['A:LOCKED', 'A:DONE'],
        stderr: ''
      })
      expect({ codeB, ...procB.output() }).toEqual({
        codeB: 0,
        lines: ['B:CONTENDED', 'B:OPENED:{"files":[],"contents":[]}'],
        stderr: ''
      })
      expect((await readFile(fixture.agentsMd)).equals(USER)).toBe(true)
      expect(await readdir(join(fixture.workspace, '.gjc'))).toEqual(['AGENTS.md'])
    } finally {
      await fixture.cleanup()
    }
  })

  it('releases stdin and settles child A cleanly when child B exits before signaling contention', async () => {
    const fixture = await createTwoProcessFixture()
    try {
      const procA = fixture.runChild('A', fixture.tmpA)
      await procA.waitForLine('A:LOCKED')
      const procB = fixture.runChild('B-fail', fixture.tmpB)
      await expect(procB.waitForLine('B:CONTENDED')).rejects.toThrow(
        /Child B-fail exited \(1\) before emitting B:CONTENDED/
      )
      await fixture.settleChildren()
      expect({ codeA: await procA.exited, ...procA.output() }).toEqual({
        codeA: 0,
        lines: ['A:LOCKED', 'A:DONE'],
        stderr: ''
      })
      expect((await readFile(fixture.agentsMd)).equals(USER)).toBe(true)
      expect(await readdir(join(fixture.workspace, '.gjc'))).toEqual(['AGENTS.md'])
      expect(await readdir(join(fixture.home, '.orca', 'locks', 'gjc-open'))).toEqual([])
    } finally {
      await fixture.cleanup()
    }
  })
})
