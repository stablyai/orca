import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildInheritedLocalPtyEnvironment } from '../../providers/local-pty/local-pty-spawn-environment'
import { createDaemonPtyEnvironment } from '../../daemon/pty-subprocess/spawn-environment'
import { isInheritedVsCodeGitAskpassDead } from './vscode-git-askpass-env'

const VSCODE_DIST = '/opt/vscode/resources/app/extensions/git/dist'
const BRIDGE_KEYS = [
  'GIT_ASKPASS',
  'VSCODE_GIT_ASKPASS_NODE',
  'VSCODE_GIT_ASKPASS_MAIN',
  'VSCODE_GIT_ASKPASS_EXTRA_ARGS',
  'VSCODE_GIT_IPC_HANDLE'
]

function stubVsCodeTerminal(
  gitAskpass = `${VSCODE_DIST}/askpass.sh`,
  scriptDir = VSCODE_DIST
): void {
  vi.stubEnv('GIT_ASKPASS', gitAskpass)
  vi.stubEnv('VSCODE_GIT_ASKPASS_NODE', '/opt/vscode/code')
  vi.stubEnv('VSCODE_GIT_ASKPASS_MAIN', `${scriptDir}/askpass-main.js`)
  vi.stubEnv('VSCODE_GIT_ASKPASS_EXTRA_ARGS', '')
  vi.stubEnv('VSCODE_GIT_IPC_HANDLE', '/run/user/1000/vscode-git-0a1b2c3d4e.sock')
}

function bridge(env: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(env).filter(([key]) => BRIDGE_KEYS.includes(key)))
}

const builders = [
  [
    'local',
    async (env?: Record<string, string>) =>
      buildInheritedLocalPtyEnvironment(env, [], await isInheritedVsCodeGitAskpassDead())
  ],
  [
    'daemon',
    async (env?: Record<string, string>) =>
      createDaemonPtyEnvironment(
        { sessionId: 'pane', cols: 80, rows: 24, env },
        await isInheritedVsCodeGitAskpassDead()
      )
  ]
] as const

afterEach(() => {
  vi.unstubAllEnvs()
})

describe.each(builders)('%s PTY environment from a VS Code terminal', (_name, build) => {
  it("drops VS Code's git askpass bridge once its window is gone", async () => {
    stubVsCodeTerminal()
    expect(bridge(await build())).toEqual({})
  })

  it("drops VS Code's empty askpass script too", async () => {
    stubVsCodeTerminal(`${VSCODE_DIST}/askpass-empty.sh`)
    expect(bridge(await build())).toEqual({})
  })

  it("drops VS Code's hashed askpass copy beside askpass-main.js", async () => {
    const copy = 'C:/Users/me/AppData/Roaming/Code/User/globalStorage/vscode.git/askpass/1f2e3d'
    stubVsCodeTerminal(`${copy}/askpass.sh`, copy)
    expect(bridge(await build())).toEqual({})
  })

  it('keeps a GIT_ASKPASS the user set themselves', async () => {
    stubVsCodeTerminal('/home/me/bin/askpass.sh')
    expect(bridge(await build())).toEqual({ GIT_ASKPASS: '/home/me/bin/askpass.sh' })
  })

  it('keeps an explicit pane env', async () => {
    stubVsCodeTerminal()
    const explicit = {
      GIT_ASKPASS: `${VSCODE_DIST}/askpass.sh`,
      VSCODE_GIT_IPC_HANDLE: '/tmp/vscode-git-explicit.sock'
    }
    expect(bridge(await build(explicit))).toEqual(explicit)
  })

  it('keeps the bridge while its VS Code window answers', async () => {
    const id = `vscode-git-${randomUUID().slice(0, 10)}`
    const handle =
      process.platform === 'win32' ? `\\\\.\\pipe\\${id}-sock` : join(tmpdir(), `${id}.sock`)
    const server = createServer().listen(handle)
    await once(server, 'listening')
    try {
      stubVsCodeTerminal()
      vi.stubEnv('VSCODE_GIT_IPC_HANDLE', handle)
      expect(bridge(await build())).toEqual({
        GIT_ASKPASS: `${VSCODE_DIST}/askpass.sh`,
        VSCODE_GIT_ASKPASS_NODE: '/opt/vscode/code',
        VSCODE_GIT_ASKPASS_MAIN: `${VSCODE_DIST}/askpass-main.js`,
        VSCODE_GIT_ASKPASS_EXTRA_ARGS: '',
        VSCODE_GIT_IPC_HANDLE: handle
      })
    } finally {
      server.close()
    }
  })
})
