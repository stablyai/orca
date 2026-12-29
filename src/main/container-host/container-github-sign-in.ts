import { ghExecFileAsync } from '../git/command-runner/hosted-cli/gh-exec-file'
import { runContainerTool } from './container-tool'

// Reads the token from stdin, so that it is not in the process list or in an error text.
const ACCEPT_TOKEN = `set -e
read -r token
passed=/root/.config/orca-github-token
current=$(gh auth token --hostname github.com 2>/dev/null || true)
if [ "$current" = "$token" ] && [ -f "$passed" ]; then exit 0; fi
# Keeps an account that the user signed in to in this container.
[ -z "$current" ] || [ "$current" = "$token" ] || [ "$current" = "$(cat "$passed" 2>/dev/null)" ] || exit 0
printf '%s\\n' "$token" | gh auth login --hostname github.com --git-protocol https --with-token
gh auth setup-git --hostname github.com
umask 077
printf '%s' "$token" > "$passed"
`

/** Gives the container the GitHub sign-in of this Mac. A failure does not stop the container. */
export async function passGithubSignIn(containerName: string): Promise<void> {
  // shortcut: uses the active `gh` account, pass the repo when a project has its own GitHub account.
  const token = await ghExecFileAsync(['auth', 'token', '--hostname', 'github.com'], {
    timeout: 5_000
  }).then(
    ({ stdout }) => stdout.trim(),
    // `gh` is missing or signed out on this Mac.
    () => ''
  )
  if (!token) {
    return
  }
  await runContainerTool(
    ['exec', '--interactive', containerName, '/bin/sh', '-c', ACCEPT_TOKEN],
    30_000,
    `${token}\n`
  ).catch((error: unknown) =>
    console.warn(`[container-hosts] Could not pass the GitHub sign-in to ${containerName}:`, error)
  )
}
