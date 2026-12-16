import type * as CookieDebugger from '../browser-cookie-debugger-session'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Session } from 'electron'
import { openCookieClearStore } from '../browser-cookie-clear-store'
import { clearPendingBrowserCookieImport } from '../staging/browser-session-cookie-staging'
import { expect, it, vi } from 'vitest'
import type { ValidatedCookie } from '../sources/browser-cookie-validation'
import type { CookieClearIdentity } from '../storage/cookie-store-contracts'
import type { CookieImportSessionStore } from './cookie-import-contracts'

const debuggerState = vi.hoisted(() => ({ attached: false, onSubmit: () => {} }))
vi.mock('../browser-cookie-debugger-session', async (original) => ({
  ...(await original<typeof CookieDebugger>()),
  openCookieDebuggerSession: () => ({
    attach: async () => {
      if (!debuggerState.attached) {
        throw new Error('Debugger is not attached')
      }
      return {
        debugger: {
          sendCommand: async (method: string) =>
            method === 'Network.getAllCookies' ? { cookies: [] } : debuggerState.onSubmit()
        }
      }
    },
    dispose: () => {}
  })
}))

vi.mock('../browser-cookie-import-diagnostics', () => ({ diag: () => {} }))

const { importValidatedCookies } = await import('./import-validated-cookies')

function cookie(name: string, value: string): ValidatedCookie {
  return {
    url: 'https://example.com/',
    name,
    value,
    domain: 'example.com',
    path: '/',
    secure: true,
    httpOnly: false,
    sameSite: 'lax',
    expirationDate: undefined,
    partition: { status: 'unpartitioned' }
  }
}

it('writes values Chromium accepts unchanged and counts the pairs it refuses', async () => {
  const written: CookieClearIdentity[] = []
  const store: Pick<CookieImportSessionStore, 'writeCookieIdentity' | 'dispose'> = {
    writeCookieIdentity: async (identity) => {
      written.push(identity)
    },
    dispose: () => {}
  }
  const input = [
    cookie('prefs', 'name=José|city=Zürich'),
    cookie('lang', '中文'),
    cookie('', 'nameless'),
    cookie('full', 'x'.repeat(4092)),
    cookie('ctl', 'a\u0001b'),
    cookie('semi', 'a;b'),
    cookie('na=me', 'v'),
    cookie('padded ', 'v'),
    cookie('padded', 'v '),
    cookie('over', 'é'.repeat(2047)),
    cookie('', '__Host-x')
  ]

  const result = await importValidatedCookies(input, input.length, {
    partition: 'persist:test',
    mutationLockOwner: {},
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: without the batch methods the import writes one cookie at a time through writeCookieIdentity.
    openWriteStore: () => store as CookieImportSessionStore
  })

  expect(written.map((identity) => [identity.name, identity.value.length])).toEqual([
    ['prefs', 21],
    ['lang', 2],
    ['', 8],
    ['full', 4092]
  ])
  expect(written[0].value).toBe('name=José|city=Zürich')
  expect(result).toMatchObject({
    ok: true,
    summary: { totalCookies: 11, importedCookies: 4, skippedCookies: 7, writeRejectedCookies: 7 }
  })
})

it('retires the older stage before a batch can land and be canceled before verification', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'orca-cookie-batch-'))
  const staged = join(directory, 'staged')
  const metadata = join(directory, 'meta.json')
  const partition = 'persist:test'
  const cancel = new AbortController()
  try {
    writeFileSync(staged, 'old')
    writeFileSync(metadata, JSON.stringify({ pendingCookieDbPath: staged }))
    const target = {
      partition,
      mutationLockOwner: {},
      openWriteStore: () =>
        openCookieClearStore(
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the stand-in debugger uses this session.
          {} as Session,
          {
            beforeFirstWrite: () =>
              clearPendingBrowserCookieImport({
                partition,
                defaultPartition: partition,
                resolveMetadataPath: () => metadata
              })
          }
        )
    }
    const run = (entry: ValidatedCookie) =>
      importValidatedCookies([entry], 1, target, { signal: cancel.signal })
    await run(cookie('sid', 'a;b'))
    expect(existsSync(staged)).toBe(true)
    await expect(run(cookie('sid', 'new'))).rejects.toThrow('Debugger is not attached')
    expect(existsSync(staged)).toBe(true)
    debuggerState.attached = true
    debuggerState.onSubmit = () => cancel.abort()
    const result = await run(cookie('sid', 'new'))
    expect(result.ok).toBe(false)
    expect(existsSync(staged)).toBe(false)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

it('does not publish refresh metadata for a persistent write that failed to flush', async () => {
  const state = { live: '', recorded: false }
  const result = await importValidatedCookies(
    [{ ...cookie('sid', 'fresh'), expirationDate: 4_102_444_800 }],
    1,
    {
      partition: 'persist:test',
      mutationLockOwner: {},
      openWriteStore: () => ({
        writeCookieIdentity: async ({ value }) => {
          state.live = value
        },
        get: async () => [],
        remove: async () => {},
        snapshotClearIdentities: async () => [],
        restoreClearIdentities: async () => {},
        dispose: () => {}
      }),
      flushStore: async () => {
        throw new Error('disk full')
      }
    },
    {
      finishWrite: async (imported) => {
        state.recorded = true
        return imported
      }
    }
  )
  expect(result.ok).toBe(false)
  expect(state).toEqual({ live: 'fresh', recorded: false })
})
