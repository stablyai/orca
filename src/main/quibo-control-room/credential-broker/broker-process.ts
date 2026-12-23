import { access, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { redactSecrets, scrubDeep } from '../../../packages/quibo/src/redaction'
import { BrokerRefusal } from './broker-request'

/** Read by the credential helper of the one git call that needs it. */
export const TOKEN_VARIABLE = 'QUIBO_BROKER_VALUE'

/** Replaced in tests only: a local server and a stand-in for `gh`. */
export type BrokerTools = { git?: string; gh?: string; github?: string }

export type ChildResult = { code: number | null; stdout: string; stderr: string }
type ChildOptions = { cwd?: string; env?: Record<string, string>; input?: string }

export type BrokerProcesses = {
  /** Empty when it starts and gone when the operation ends. */
  folder: string
  github: string
  git: (args: string[], options?: ChildOptions) => Promise<ChildResult>
  gh: (args: string[], options?: ChildOptions) => Promise<ChildResult>
}

const PASSED_ON =
  /^(?:https?_proxy|no_proxy|all_proxy|ssl_cert_file|ssl_cert_dir|git_ssl_cainfo|systemroot|windir|comspec|pathext)$/i

/** Never the PATH of the app or of a workspace, which could hold a program that pretends to be git. */
function programFolders(): string[] {
  if (process.platform === 'win32') {
    const files = process.env.ProgramFiles ?? 'C:\\Program Files'
    return [`${files}\\Git\\cmd`, `${files}\\GitHub CLI`, `${process.env.SystemRoot}\\System32`]
  }
  return [
    '/usr/bin',
    '/bin',
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/home/linuxbrew/.linuxbrew/bin',
    '/run/current-system/sw/bin',
    '/snap/bin'
  ]
}

async function findProgram(name: 'git' | 'gh'): Promise<string> {
  const file = process.platform === 'win32' ? `${name}.exe` : name
  for (const folder of programFolders()) {
    const path = join(folder, file)
    if (
      await access(path).then(
        () => true,
        () => false
      )
    ) {
      return path
    }
  }
  throw new BrokerRefusal(
    `Quibo found no ${name} in the system's own program folders. Install ${name} for the whole computer.`
  )
}

/** Built from nothing, so no debug switch, config or credential of this computer gets in. */
function childEnvironment(folder: string): Record<string, string> {
  const passed = Object.entries(process.env).flatMap(([name, value]) =>
    value !== undefined && PASSED_ON.test(name) ? [[name, value] as const] : []
  )
  return {
    ...Object.fromEntries(passed),
    PATH: programFolders().join(delimiter),
    HOME: folder,
    USERPROFILE: folder,
    APPDATA: folder,
    LOCALAPPDATA: folder,
    TMPDIR: folder,
    TEMP: folder,
    TMP: folder,
    XDG_CONFIG_HOME: folder,
    XDG_STATE_HOME: folder,
    LC_ALL: 'C',
    NO_COLOR: '1',
    GH_CONFIG_DIR: folder,
    GH_PROMPT_DISABLED: '1',
    GH_NO_UPDATE_NOTIFIER: '1',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: join(folder, 'no-config'),
    GIT_TERMINAL_PROMPT: '0'
  }
}

/** Gives one operation its own empty home, and removes it whatever happens. */
export async function withBrokerProcesses<T>(
  tools: BrokerTools,
  run: (processes: BrokerProcesses) => Promise<T>
): Promise<T> {
  const root = await mkdtemp(join(tmpdir(), 'quibo-broker-'))
  const folder = join(root, 'home')
  const start =
    (name: 'git' | 'gh') =>
    async (args: string[], { cwd = folder, env, input }: ChildOptions = {}) => {
      const result = await runProcess({
        program: tools[name] ?? (await findProgram(name)),
        args,
        cwd,
        env: { ...childEnvironment(folder), ...env },
        input: input ?? '',
        timeoutMs: 180_000,
        maxOutputBytes: 8 * 1024 * 1024,
        killOnOutputLimit: true
      })
      const complete = !result.timedOut && !result.outputTruncated
      return {
        code: complete ? result.code : null,
        stdout: result.stdout,
        stderr: result.stderr
      }
    }
  try {
    await mkdir(folder)
    return await run({
      folder,
      github: tools.github ?? 'https://github.com',
      git: start('git'),
      gh: start('gh')
    })
  } finally {
    await rm(root, { recursive: true, force: true }).catch(() => {})
  }
}

/** The value itself in every form it is sent in, then anything else that looks like a secret. */
export function withoutSecrets(text: string, token: string): string {
  const forms = [
    Buffer.from(`x-access-token:${token}`).toString('base64'),
    Buffer.from(token).toString('base64').replace(/=+$/, ''),
    encodeURIComponent(token),
    token
  ]
  const without = forms.reduce((out, form) => out.replaceAll(form, '[redacted]'), text)
  try {
    // Field by field, so that an answer the engine reads stays valid JSON.
    return JSON.stringify(scrubDeep(JSON.parse(without), Infinity))
  } catch {
    return redactSecrets(without)
  }
}
