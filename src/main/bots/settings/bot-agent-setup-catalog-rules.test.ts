import { expect, it } from 'vitest'
import {
  CLAUDE_SESSION_OPTION_CATALOG as CLAUDE,
  CODEX_SESSION_OPTION_CATALOG as CODEX
} from '#shared/agent-session/options/catalog-providers/agent-session-option-catalog-claude-codex'
import {
  reconcileCarriedOptions,
  validateBotLaunch,
  type CatalogContext
} from './bot-agent-setup-catalog-rules'

it('allows valid Claude ultracode values under static fallback while keeping other checks', () => {
  const claude: CatalogContext = { kind: 'static', catalogAgent: 'claude', staticCatalog: CLAUDE }
  const codex: CatalogContext = { kind: 'static', catalogAgent: 'codex', staticCatalog: CODEX }
  const seed: CatalogContext = {
    kind: 'live',
    catalogAgent: 'claude',
    fastModeSupported: false,
    verifiedModels: [],
    fallback: CLAUDE
  }
  const carried = reconcileCarriedOptions(
    'claude',
    'sonnet',
    { effort: 'high', ultracode: 'true', fastMode: 'true' },
    claude
  )
  const run = (options: Record<string, string>, model?: string, ctx: CatalogContext = claude) =>
    validateBotLaunch('claude', { ...(model ? { model } : {}), options }, ctx, {}, false)

  expect(carried).toEqual({ effort: 'high', ultracode: 'true' })
  expect(() => run(carried, 'sonnet')).not.toThrow()
  expect(() => run({ effort: 'medium', ultracode: 'false' }, 'sonnet')).not.toThrow()
  expect(() => run({ ultracode: 'false' })).not.toThrow()
  expect(() => run({ ultracode: 'true' }, 'sonnet', seed)).not.toThrow()
  expect(() => run({ ultracode: 'yes' }, 'sonnet')).toThrow(
    'Model "sonnet" on claude does not support ultracode "yes". Supported values: true, false.'
  )
  expect(() => run({ effort: 'bogus' }, 'sonnet')).toThrow('does not support effort "bogus".')
  expect(() => run({ fastMode: 'true' }, 'sonnet')).toThrow('does not support option "fastMode".')
  expect(() =>
    validateBotLaunch('codex', { model: 'gpt-5.5', options: { ultracode: 'true' } }, codex, {})
  ).toThrow('Agent "codex" does not support option "ultracode".')
})
