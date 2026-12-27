import { probeLocalSocket } from '../../network/local-socket-probe'

// VS Code's git extension points terminal git at an IPC socket in its own window (terminalAuthentication).
const VSCODE_GIT_BRIDGE_KEYS = new Set([
  'VSCODE_GIT_IPC_HANDLE',
  'VSCODE_GIT_ASKPASS_NODE',
  'VSCODE_GIT_ASKPASS_MAIN',
  'VSCODE_GIT_ASKPASS_EXTRA_ARGS'
])
const ASKPASS_SCRIPT = /[\\/]askpass(?:-empty)?\.sh$/
const VSCODE_GIT_DIST = /[\\/]extensions[\\/]git[\\/]dist[\\/][^\\/]+$/

function parentDir(path: string): string {
  return path.replace(/[\\/][^\\/]*$/, '')
}

/** VS Code ships askpass.sh beside askpass-main.js: in extensions/git/dist, or a hashed copy on Windows setups. */
function isVsCodeAskpassScript(path: string, askpassMain: string | undefined): boolean {
  if (!ASKPASS_SCRIPT.test(path)) {
    return false
  }
  return (
    VSCODE_GIT_DIST.test(path) ||
    (askpassMain !== undefined && parentDir(askpassMain) === parentDir(path))
  )
}

/** True only when Orca inherited a bridge whose VS Code window is gone; a live window still answers prompts. */
export async function isInheritedVsCodeGitAskpassDead(): Promise<boolean> {
  const handle = process.env.VSCODE_GIT_IPC_HANDLE
  return handle ? (await probeLocalSocket(handle)) === 'absent' : false
}

/** Every HTTPS credential prompt fails on a dead bridge. A user's own GIT_ASKPASS stays. */
export function removeInheritedVsCodeGitAskpass(env: Record<string, string | undefined>): void {
  const keys = Object.keys(env)
  const keyFor = (name: string): string | undefined =>
    keys.find((key) => key.toUpperCase() === name)
  if (keyFor('VSCODE_GIT_IPC_HANDLE') === undefined) {
    return
  }
  const askpassKey = keyFor('GIT_ASKPASS')
  const mainKey = keyFor('VSCODE_GIT_ASKPASS_MAIN')
  const askpass = askpassKey === undefined ? undefined : env[askpassKey]
  if (askpassKey && askpass && isVsCodeAskpassScript(askpass, mainKey && env[mainKey])) {
    delete env[askpassKey]
  }
  for (const key of keys) {
    if (VSCODE_GIT_BRIDGE_KEYS.has(key.toUpperCase())) {
      delete env[key]
    }
  }
}
