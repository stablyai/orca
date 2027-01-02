import { runProcess } from '@orca/process-host'
import { BITWARDEN_ITEM_ID_RE } from '#shared/project/secrets/project-secret-types'
import { isRecord } from '#shared/validation/record'
import { resolveWindowsCommandAsync } from '../../windows/windows-command-paths'

const LOCKED = 'Bitwarden is locked. Run bw unlock on this host and update the session key.'
const FAILED = 'Bitwarden lookup failed. Check the bw CLI on this host.'

export async function readBitwardenPassword(
  itemId: string,
  sessionKey: string | null,
  signal?: AbortSignal
): Promise<{ password: string } | { error: string }> {
  if (typeof itemId !== 'string' || !BITWARDEN_ITEM_ID_RE.test(itemId)) {
    return { error: 'Invalid Bitwarden item ID. Enter a login item UUID.' }
  }
  if (!sessionKey) {
    return { error: 'Bitwarden session unavailable. Update the session key on this host.' }
  }
  try {
    const result = await runProcess({
      program: await resolveWindowsCommandAsync('bw'),
      args: ['get', 'item', itemId, '--nointeraction', '--response'],
      env: { ...process.env, BW_SESSION: sessionKey },
      signal,
      terminationBarrier: true,
      timeoutMs: 10_000
    })
    if (result.timedOut) {
      return { error: 'Bitwarden lookup timed out. Check bw on this host.' }
    }
    // Never forward CLI output or parser errors. Both may contain vault data.
    const response: unknown = JSON.parse(result.stdout)
    if (!isRecord(response)) {
      return { error: FAILED }
    }
    if (result.code !== 0 || response.success !== true) {
      switch (response.message) {
        case 'You are not logged in.':
          return { error: 'Bitwarden is logged out. Run bw login on this host.' }
        case 'Vault is locked.':
          return { error: LOCKED }
        case 'Not found.':
          return { error: 'Bitwarden item not found. Check the ID and run bw sync on this host.' }
        default:
          return { error: FAILED }
      }
    }
    // The CLI also searches by name. Only accept an exact item ID match.
    const item = response.data
    if (!isRecord(item) || item.id !== itemId || !isRecord(item.login)) {
      return { error: 'Bitwarden did not return the requested login item.' }
    }
    const password = item.login.password
    return typeof password === 'string' && password.length > 0 && !password.includes('\0')
      ? { password }
      : { error: 'The Bitwarden login has no usable password.' }
  } catch (error) {
    return {
      error:
        isRecord(error) && error.code === 'ENOENT'
          ? 'Bitwarden CLI not found. Install bw on this host and check PATH.'
          : FAILED
    }
  }
}
