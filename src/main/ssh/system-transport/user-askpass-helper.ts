import { runProcess } from '@orca/process-host'

export type UserAskpassRequest = {
  helperPath: string
  /** OpenSSH's exact prompt text, which helpers match on. */
  prompt: string
}

// OpenSSH reads one line of at most 1023 bytes from askpass.
const MAX_ANSWER_BYTES = 1023

/** Mirrors OpenSSH's choice; SSH_ASKPASS alone does not count, because many desktops export it. */
export function findForcedUserAskpass(env: NodeJS.ProcessEnv = process.env): string | null {
  const requirement = env.SSH_ASKPASS_REQUIRE?.toLowerCase()
  const isForced =
    requirement === 'force' ||
    (requirement === 'prefer' && Boolean(env.DISPLAY || env.WAYLAND_DISPLAY))
  return (isForced && env.SSH_ASKPASS) || null
}

/** Resolves null when the helper gives no answer; a failed lookup often prints an empty line and exits 0. */
export async function runUserAskpass(
  { helperPath, prompt }: UserAskpassRequest,
  signal: AbortSignal
): Promise<string | null> {
  try {
    const { code, stdout } = await runProcess({
      // Like OpenSSH's execlp, sh also runs a script that has no #! line.
      program: '/bin/sh',
      args: ['-c', 'exec "$0" "$1"', helperPath, prompt],
      timeoutMs: null,
      maxOutputBytes: MAX_ANSWER_BYTES,
      signal,
      // A script helper's dialog is its child, so stop the whole group.
      terminationBarrier: true
    })
    return (code === 0 && stdout.split(/[\r\n]/, 1)[0]) || null
  } catch {
    return null
  }
}
