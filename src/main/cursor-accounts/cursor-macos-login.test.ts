import { expect, it } from 'vitest'
import {
  createCursorMacosLogin,
  type SecurityCall,
  type SecurityResult
} from './cursor-macos-login'
import { isSafeCursorSecret } from './cursor-credential'

function memoryKeychain() {
  const items = new Map<string, string>()
  let auth: Record<string, unknown> | null = null
  let failVerify = false
  let wroteWhileFailing = false
  const calls: SecurityCall[] = []
  const serviceOf = (args: string[]): string => args[args.indexOf('-s') + 1] ?? ''
  const run = async (call: SecurityCall): Promise<SecurityResult> => {
    calls.push(call)
    if (call.args[0] === 'find-generic-password') {
      const service = serviceOf(call.args)
      if (failVerify && wroteWhileFailing && service === 'cursor-access-token') {
        failVerify = false
        wroteWhileFailing = false
        return { code: 0, stdout: 'not-the-token-we-wrote\n', stderr: '' }
      }
      const value = items.get(service)
      return value === undefined
        ? { code: 44, stdout: '', stderr: 'could not be found' }
        : { code: 0, stdout: `${value}\n`, stderr: '' }
    }
    if (call.args[0] === 'delete-generic-password') {
      items.delete(serviceOf(call.args))
      return { code: 0, stdout: '', stderr: '' }
    }
    if (call.args[0] === '-i') {
      if (failVerify) {
        wroteWhileFailing = true
      }
      for (const line of (call.stdin ?? '').split('\n')) {
        const match = line.match(/^add-generic-password -U -s (\S+) -a cursor-user -w (\S+)$/)
        if (!match) {
          continue
        }
        items.set(match[1] ?? '', match[2] ?? '')
      }
      return { code: 0, stdout: '', stderr: '' }
    }
    return { code: 1, stdout: '', stderr: 'unsupported' }
  }
  return {
    calls,
    items,
    auth: () => auth,
    failNextVerify: () => {
      failVerify = true
      wroteWhileFailing = false
    },
    login: createCursorMacosLogin({
      run,
      readAuthInfo: async () => auth,
      writeAuthInfo: async (info) => {
        auth = info
      }
    })
  }
}

it('refuses a secret security cannot store unquoted', () => {
  expect(isSafeCursorSecret('header.payload-sig_a+/=')).toBe(true)
  expect(isSafeCursorSecret('has a space')).toBe(false)
  expect(isSafeCursorSecret('')).toBe(false)
})

it('refuses to write when the login is no longer the one just read', async () => {
  const keychain = memoryKeychain()
  keychain.items.set('cursor-access-token', 'already-there')
  await expect(
    keychain.login.write(
      { accessToken: 'next-token', refreshToken: null, apiKey: null, authInfo: null },
      null
    )
  ).rejects.toThrow('changed before it could be updated')
  expect(keychain.calls.some((call) => call.args[0] === '-i')).toBe(false)
  expect(keychain.items.get('cursor-access-token')).toBe('already-there')
})

it('rolls the previous login back when the new one does not read back', async () => {
  const keychain = memoryKeychain()
  await keychain.login.write(
    {
      accessToken: 'first-token',
      refreshToken: 'first-refresh',
      apiKey: null,
      authInfo: { email: 'first@example.com' }
    },
    null
  )
  keychain.failNextVerify()
  await expect(
    keychain.login.write(
      {
        accessToken: 'second-token',
        refreshToken: null,
        apiKey: null,
        authInfo: { email: 'second@example.com' }
      },
      'first-token'
    )
  ).rejects.toThrow('Could not update the Cursor login.')
  expect(keychain.items.get('cursor-access-token')).toBe('first-token')
  expect(keychain.items.get('cursor-refresh-token')).toBe('first-refresh')
  expect(keychain.auth()).toEqual({ email: 'first@example.com' })
  expect(keychain.calls.filter((call) => call.args[0] === '-i').length).toBeGreaterThan(1)
})
