import { z } from 'zod'
import { BROWSER_FAMILY_LABELS } from '#shared/browser/browser-family-labels'
import {
  browserCookieImportFailure,
  type BrowserCookieImportFailure
} from '#shared/browser/cookies/browser-cookie-import-failure-copy'
import type { BrowserSourceCookiesResult } from '#shared/browser/cookies/browser-source-cookies'
import type {
  BrowserCookieImportResult,
  BrowserSessionProfileSource
} from '#shared/browser/workspaces/browser-workspace-types'
import { isRefusedByHost } from '#shared/older-versions/hosts-before'
import type { RuntimeRpcResponse } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import { RUNTIME_RPC_REPLY_TOO_LARGE_CODE } from '#shared/remote-runtime/rpc/runtime-rpc-staged-reply'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { isPlainRecord } from '#shared/validation/plain-record'
import { getRuntimeEnvironmentRegistryRoot } from '../../../runtime/environments/catalog/runtime-environment-registry-root'
import { callRuntimeEnvironment } from '../../../runtime/environments/requests/runtime-environment-transport-routing'
import type { RouteCookieImportSource } from '../route-partition/browser-route-partition-cookie-import'
import { readJsonCookiePartition } from '../sources/browser-cookie-source-partition'
import { validateCookieEntry } from '../sources/browser-cookie-validation'

// The server may be waiting on a keychain prompt, or copying a large cookie database.
const READ_TIMEOUT_MS = 60_000

type LeftOut = Extract<BrowserSourceCookiesResult, { ok: true }>['leftOut']

// Checks only the reply's shape; each cookie then passes the checks a cookie file's entries do.
const SourceCookiesReply = lazyZodSchema(() =>
  z.discriminatedUnion('ok', [
    z.object({
      ok: z.literal(true),
      cookies: z.array(z.record(z.string(), z.unknown())),
      undecryptable: z.array(
        z.object({
          name: z.string(),
          domain: z.string(),
          path: z.string(),
          partitionKey: z.unknown().optional()
        })
      ),
      totalCookies: z.number().int().nonnegative(),
      leftOut: z.object({
        partitionSkippedCookies: z.number().optional(),
        partitionSkipBreakdown: z
          .custom<LeftOut['partitionSkipBreakdown']>(isPlainRecord)
          .optional(),
        warning: z.custom<LeftOut['warning']>(isPlainRecord).optional()
      }),
      // A newer server may know browsers this version has no name for.
      source: z.object({
        browserFamily: z.custom<BrowserSessionProfileSource['browserFamily']>(
          (value) => typeof value === 'string'
        ),
        profileName: z.string().optional()
      })
    }),
    z.object({
      ok: z.literal(false),
      reason: z.string(),
      reasonCode: z.string().optional(),
      reasonParams: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
      reasonDetail: z.string().optional()
    })
  ])
)

type ServerCookies = Extract<z.infer<typeof SourceCookiesReply>, { ok: true }>

/** A paired server's own browser as an import source. Windows get counts back, never the values. */
export async function pairedServerCookieImportSource(request: {
  environmentId: string
  /** The pairing the jar belongs to; another server's cookies must not reach it. */
  pairingRevision: number
  browserFamily: string
  browserProfile?: string
  sites?: readonly string[]
}): Promise<RouteCookieImportSource | BrowserCookieImportFailure> {
  const read = await readServerCookies(request)
  if (!read.ok) {
    return read
  }
  return {
    importInto: (partition, options) =>
      importServerCookies(read, partition, request.sites, options?.saveSessionCookies),
    badge: { ...read.source, fromServer: true }
  }
}

async function readServerCookies({
  environmentId,
  pairingRevision,
  ...params
}: Parameters<typeof pairedServerCookieImportSource>[0]): Promise<
  ServerCookies | BrowserCookieImportFailure
> {
  let response: RuntimeRpcResponse<unknown>
  try {
    response = await callRuntimeEnvironment(
      getRuntimeEnvironmentRegistryRoot(),
      environmentId,
      'browser.profileReadSourceCookies',
      params,
      READ_TIMEOUT_MS,
      pairingRevision
    )
  } catch (error) {
    console.warn("[browser] could not read the server's cookies:", error)
    return browserCookieImportFailure('connectionEnded')
  }
  if (!response.ok) {
    const { code, message } = response.error
    if (code === RUNTIME_RPC_REPLY_TOO_LARGE_CODE) {
      return browserCookieImportFailure('tooManyCookies')
    }
    if (code === 'runtime_environment_changed') {
      return browserCookieImportFailure('serverRepaired')
    }
    // Any server lists its browsers for tabs it draws itself; not every one can hand their logins over.
    if (isRefusedByHost(response.error)) {
      const { browserFamily } = params
      return browserCookieImportFailure('sourceMachineChanged', {
        browser: BROWSER_FAMILY_LABELS[browserFamily] ?? browserFamily
      })
    }
    return { ok: false, reason: message, onServer: true }
  }
  const reply = SourceCookiesReply.safeParse(response.result)
  if (!reply.success) {
    return { ok: false, reason: 'The server sent an unreadable list of cookies.' }
  }
  return reply.data.ok ? reply.data : { ...reply.data, onServer: true }
}

async function importServerCookies(
  read: ServerCookies,
  partition: string,
  sites: readonly string[] | undefined,
  saveSessionCookies: boolean | undefined
): Promise<BrowserCookieImportResult> {
  const cookies = read.cookies.flatMap((entry) => validateCookieEntry(entry) ?? [])
  const { importCookiesIntoPartition } = await import('../imports/import-cookies-into-partition')
  const result = await importCookiesIntoPartition(cookies, read.totalCookies, partition, {
    // The server already kept to these sites; with nothing readable there, its warning says why.
    ...(sites && cookies.length > 0 ? { sites } : {}),
    protectedSlots: read.undecryptable.map(({ partitionKey, ...slot }) => ({
      ...slot,
      partition: readJsonCookiePartition(partitionKey)
    })),
    saveSessionCookies
  })
  return result.ok ? { ...result, summary: { ...result.summary, ...read.leftOut } } : result
}
