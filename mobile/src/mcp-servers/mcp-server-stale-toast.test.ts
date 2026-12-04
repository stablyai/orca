import { afterEach, expect, it } from 'vitest'
import deCatalog from '../i18n/locales/de.json'
import { activateMobileUiLocale, mobileI18n, translate } from '../i18n/mobile-i18n'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { showMcpAppliesToast, type McpToastAction } from './mcp-server-stale-toast'

type Catalog = Record<string, unknown>
const current = deCatalog as Catalog
const currentMcp = current.mcpServers as Record<string, string>

// A phone can keep an older per-host catalog copy, or have none for this key yet.
const { restartAction: _dropped, ...olderMcp } = currentMcp
const olderCatalog: Catalog = {
  ...current,
  mcpServers: { ...olderMcp, restartSessions: 'Neu starten ({{count}})' }
}
const missingCatalog: Catalog = { ...current, mcpServers: olderMcp }

async function useGermanCatalog(catalog: Catalog): Promise<void> {
  mobileI18n.removeResourceBundle('de', 'translation')
  mobileI18n.addResourceBundle('de', 'translation', catalog, false, true)
  await activateMobileUiLocale('de')
}

async function offeredAction(): Promise<McpToastAction | undefined> {
  const client = {
    sendRequest: async () => ({ id: '1', ok: true, result: { count: 2, restartable: 2, busy: 0 } })
  } as unknown as RpcClient
  let offered: McpToastAction | undefined
  await showMcpAppliesToast({
    client,
    run: async () => null,
    showToast: (_message, action) => {
      offered = action
    },
    t: translate
  })
  return offered
}

afterEach(async () => {
  mobileI18n.removeResourceBundle('de', 'translation')
  await activateMobileUiLocale('en')
})

it('labels the offered Restart action without an unfilled count in English', async () => {
  const label = (await offeredAction())?.label
  expect(label).toBeTruthy()
  expect(label).not.toContain('{{')
})

it('uses the current catalog’s count-free action label', async () => {
  await useGermanCatalog(current)
  const label = (await offeredAction())?.label
  expect(label).toBe(currentMcp.restartAction)
  expect(label).not.toContain('{{')
})

it('falls back without an unfilled count when an older catalog has only the counted key', async () => {
  await useGermanCatalog(olderCatalog)
  const label = (await offeredAction())?.label
  expect(label).toBeTruthy()
  expect(label).not.toContain('{{')
})

it('falls back without an unfilled count when the catalog lacks the action key', async () => {
  await useGermanCatalog(missingCatalog)
  const label = (await offeredAction())?.label
  expect(label).toBeTruthy()
  expect(label).not.toContain('{{')
})

it('still fills the count for an older build’s counted lookup against the current catalog', async () => {
  await useGermanCatalog(current)
  const olderLabel = translate('mcpServers.restartSessions', 'Restart {{count}} sessions', {
    count: 2,
    defaultValue_one: 'Restart {{count}} session'
  })
  expect(olderLabel).toContain('2')
  expect(olderLabel).not.toContain('{{')
})
