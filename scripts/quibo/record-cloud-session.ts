// Records a Claude cloud session so Quibo's Agents view shows it. Run it in the project's folder, with <quibo> as this checkout:
//   python3 <quibo-cloud-launch.py> brief.txt | <quibo>/node_modules/.bin/bun <quibo>/scripts/quibo/record-cloud-session.ts --ticket Q-1
//   <quibo>/node_modules/.bin/bun <quibo>/scripts/quibo/record-cloud-session.ts --ticket Q-1 --session session_...
import { execFileSync } from 'node:child_process'
import { text } from 'node:stream/consumers'
import { parseArgs } from 'node:util'
import { registerCloudSession } from '../../src/main/quibo-control-room/cloud-sessions/cloud-session-store'
import {
  cloudSessionUrl,
  isCloudSessionId,
  parseCloudLaunchOutput
} from '../../src/shared/quibo/cloud-session'

function git(...args: string[]): string | null {
  try {
    return execFileSync('git', args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true
    }).trim()
  } catch {
    return null
  }
}

/** The project's main checkout: a linked worktree may be deleted before the session is opened. */
function projectPath(): string {
  const first = git('worktree', 'list', '--porcelain')?.split(/\r?\n/)[0]
  return first?.startsWith('worktree ') ? first.slice('worktree '.length) : process.cwd()
}

/** Claude cloud clones `origin`, so its branch and PR are there. */
function githubRepo(): string | null {
  const origin = git('remote', 'get-url', 'origin') ?? ''
  return /github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(origin)?.[1] ?? null
}

const { values } = parseArgs({
  options: { ticket: { type: 'string' }, session: { type: 'string' } }
})
let id = values.session
if (id === undefined) {
  const output = await text(process.stdin)
  process.stdout.write(output)
  id = parseCloudLaunchOutput(output)?.id
}
if (!id || !isCloudSessionId(id)) {
  console.error('No Claude cloud session found, so nothing was recorded.')
  process.exit(1)
}
await registerCloudSession({
  id,
  ticket: values.ticket?.trim() || null,
  projectPath: projectPath(),
  repo: githubRepo()
})
console.log(`Recorded ${id} in Quibo: ${cloudSessionUrl(id)}`)
