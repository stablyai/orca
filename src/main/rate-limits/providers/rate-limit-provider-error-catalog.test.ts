import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { KNOWN_RATE_LIMIT_ERRORS_C } from '../../../shared/agent-usage/status-copy/rate-limit-user-facing-error-catalog-c'
import {
  formatRateLimitUserFacingError,
  getKnownRateLimitErrorKey
} from '../../../shared/agent-usage/status-copy/rate-limit-user-facing-error'
import { getProviderUsageErrorMessage } from '../../../shared/agent-usage/status-copy/usage-error-copy'

/**
 * [provider file, catalog key, message the host sends, source text when the host builds it
 * from a template]. The source text must appear verbatim, so rewording a host sentence fails here
 * instead of silently showing English again.
 */
type Case = [file: string, key: string, message: string, source?: string]

const NA = 'Antigravity usage is not available.'
const AG = 'antigravity/antigravity-usage-error.ts'
const AG_CMD = 'antigravity/antigravity-usage-command.ts'
const AG_GATE = 'antigravity/antigravity-usage-credential-gate.ts'
const COPILOT = 'copilot/copilot-fetcher.ts'
const GROK = 'grok/grok-cli-usage.ts'
const MUSE = 'muse/muse-usage-response.ts'
const OC_API = 'opencode-go/opencode-go-usage-api.ts'
const OC = 'opencode-go/opencode-go-usage-source-selection.ts'
const OC_THROWN =
  "OpenCode Go usage request failed (${error instanceof Error ? error.name : 'network error'})"
const AG_NO_QUOTA = `${NA} The Antigravity CLI did not report a quota\${exitDetail}.`

const CASES: Case[] = [
  [
    'codex/codex-rpc-failure-kind.ts',
    'codexTemporarilyRateLimited',
    'Codex usage is temporarily rate limited.'
  ],
  [
    COPILOT,
    'copilotNoLocalSignIn',
    'No GitHub Copilot CLI sign-in found on this computer — run `copilot login` in a terminal.'
  ],
  [
    'copilot/copilot-wsl-usage.ts',
    'copilotNoWslSignIn',
    'No GitHub Copilot CLI sign-in found in WSL (Ubuntu-24.04) — run `copilot login` there.',
    'No GitHub Copilot CLI sign-in found in ${where} — run \\`copilot login\\` there.'
  ],
  [COPILOT, 'copilotUnexpectedUsageResponse', 'Unexpected response from GitHub Copilot usage API.'],
  [
    COPILOT,
    'copilotCreditsNotReadYet',
    'Copilot CLI login found, but AI credits could not be read yet. Run a Copilot CLI command or sign in to the same account with `gh auth login`.'
  ],
  [
    COPILOT,
    'copilotCachedGhSignedOut',
    "Showing Copilot CLI's cached usage. Sign in with `gh auth login` to refresh."
  ],
  [
    COPILOT,
    'copilotCachedGhMissing',
    "Showing Copilot CLI's cached usage. Install GitHub CLI and sign in to refresh."
  ],
  [
    COPILOT,
    'copilotCachedGhMismatch',
    "Showing Copilot CLI's cached usage for @work-user. GitHub CLI is signed in as @personal-user.",
    "Showing Copilot CLI's cached usage for @${login}. GitHub CLI is signed in as @${ghLogin}."
  ],
  [
    COPILOT,
    'copilotCachedRefreshFailed',
    "GitHub CLI could not refresh Copilot CLI's cached usage."
  ],
  [
    'copilot/copilot-wsl-usage.ts',
    'copilotCachedWslGhSetup',
    "Showing Copilot CLI's cached usage from WSL (Ubuntu-24.04). Sign in the Windows GitHub CLI as @work-user to refresh.",
    "Showing Copilot CLI's cached usage from ${where}. Sign in the Windows GitHub CLI as @${login} to refresh."
  ],
  [GROK, 'grokRefreshCancelled', 'Grok usage refresh was cancelled.'],
  [GROK, 'grokCapabilityCheckFailed', 'Grok CLI capability check failed'],
  [GROK, 'grokUsageTimedOut', 'Grok usage request timed out'],
  [GROK, 'grokUsageUnparseable', 'Grok usage response could not be parsed'],
  [
    MUSE,
    'museApiKeySignIn',
    'Muse usage is unavailable. Muse is signed in with an API key, not a subscription.'
  ],
  [
    MUSE,
    'museNoAllowance',
    'Muse usage is unavailable. This account has no Muse subscription allowance.'
  ],
  [
    MUSE,
    'museAllowanceNotReported',
    'Muse usage is unavailable. Muse did not report a subscription allowance.'
  ],
  [
    MUSE,
    'museUsageNotReported',
    'Muse has not reported usage in this window yet. Usage appears after you next use Muse.'
  ],
  [
    OC_API,
    'opencodeGoFailedStatus',
    'OpenCode Go usage request failed (502)',
    'OpenCode Go usage request failed (${status})'
  ],
  [
    OC_API,
    'opencodeGoFailedNetwork',
    'OpenCode Go usage request failed (network error)',
    OC_THROWN
  ],
  [OC_API, 'opencodeGoFailedErrorName', 'OpenCode Go usage request failed (TypeError)', OC_THROWN],
  [OC_API, 'opencodeGoUnparseable', 'Could not parse OpenCode Go usage response'],
  [
    OC,
    'opencodeGoNoSubscription',
    'This OpenCode account has no OpenCode Go subscription. Subscribe at opencode.ai to see Go usage.'
  ],
  [
    OC,
    'opencodeConsoleSignInRejected',
    'OpenCode Console rejected the saved sign-in. Open OpenCode and run /connect, or add an OpenCode Go key in Settings.'
  ],
  [
    OC,
    'opencodeGoApiKeyRejected',
    'The OpenCode Go API key was rejected. Run /connect in OpenCode, or replace the key in Settings.'
  ],
  [OC, 'opencodeGoCancelled', 'OpenCode Go usage request cancelled'],
  [OC, 'opencodeGoNoCredentials', 'No OpenCode Go API key or session cookie configured'],
  [
    OC,
    'opencodeCredentialDatabaseUnreadable',
    "Could not read OpenCode's credential database, so OPENCODE_API_KEY was not used; it may be a Zen key. Add your OpenCode Go key in Settings, or retry."
  ],
  [
    AG,
    'antigravityRateLimited',
    'Antigravity usage is not available right now. The Antigravity API is rate-limiting this account.'
  ],
  [
    AG,
    'antigravityNotEntitled',
    `${NA} This account is signed in but not entitled to Antigravity quota.`
  ],
  [
    AG,
    'antigravityServerError',
    'Antigravity usage is not available right now. The Antigravity API returned a server error.'
  ],
  [
    AG,
    'antigravityUsageCommandUnsupported',
    `${NA} This version of the Antigravity CLI answers \`/usage\` as a prompt instead of a command, so Orca stopped asking rather than spend quota on it. Update \`agy\` and restart Orca.`
  ],
  [
    AG,
    'antigravityCliStartFailed',
    `${NA} The Antigravity CLI could not be started: spawn agy ENOENT.`,
    `${NA} The Antigravity CLI could not be started: \${error instanceof Error ? error.message : 'unknown error'}.`
  ],
  [
    AG,
    'antigravityUnsupportedSystemProxy',
    `${NA} The OS system proxy uses a protocol (SOCKS4/QUIC) that \`agy\` does not support. Configure an HTTP, HTTPS, or SOCKS5 proxy under Settings → Advanced → Network.`
  ],
  [
    AG,
    'antigravityConflictingSystemProxy',
    `${NA} The OS PAC proxy routes Antigravity’s quota and OAuth endpoints through different proxies, which \`agy\` cannot represent at once. Configure a single proxy under Settings → Advanced → Network.`
  ],
  [
    AG,
    'antigravityProxyAuthRequired',
    `${NA} The network proxy requires authentication (HTTP 407). Configure proxy credentials under Settings → Advanced → Network.`
  ],
  [AG, 'antigravityQuotaUnreadable', `${NA} The CLI could not read this account’s quota.`],
  [
    AG,
    'antigravityAgyReported',
    `${NA} agy reported: quota service down`,
    `${NA} agy reported: \${envelopeError}`
  ],
  [
    AG,
    'antigravityAgyReportedExit',
    `${NA} agy reported (exit 2): quota service down`,
    `${NA} agy reported\${exitDetail}: \${stderrDetail}`
  ],
  [
    AG,
    'antigravityNoQuotaReported',
    `${NA} The Antigravity CLI did not report a quota.`,
    AG_NO_QUOTA
  ],
  [
    AG,
    'antigravityNoQuotaReportedExit',
    `${NA} The Antigravity CLI did not report a quota (exit 1).`,
    AG_NO_QUOTA
  ],
  [AG_GATE, 'antigravitySignedOut', `${NA} Sign in with \`agy\` to report this account’s quota.`],
  [AG_GATE, 'antigravityRefreshCancelled', 'Antigravity usage refresh was cancelled.'],
  [
    AG_GATE,
    'antigravityKeyringProbeTimedOut',
    'Antigravity usage could not check the system keyring in time. Try refreshing usage again.'
  ],
  [
    '../../../shared/agent-usage/rate-limits/antigravity-unconfirmed-usage.ts',
    'antigravityAccountUnconfirmed',
    `${NA} Orca could not confirm which account it belongs to. Refresh usage to try again.`
  ],
  [
    AG_CMD,
    'antigravityCliTooOld',
    'Antigravity usage needs agy 1.1.11 or newer (found 1.0.9). Update the agy CLI to show quota in the status bar.',
    'Antigravity usage needs agy ${minVersion} or newer (found ${detectedVersion}). Update the agy CLI to show quota in the status bar.'
  ],
  [
    AG_CMD,
    'antigravityCliVersionUnreadable',
    'Antigravity usage is unavailable because the agy CLI version could not be read. Update agy to 1.5.30 or newer.',
    'Antigravity usage is unavailable because the agy CLI version could not be read. Update agy to ${minVersion} or newer.'
  ],
  [
    AG_CMD,
    'antigravityUnifiedSessionCliTooOld',
    'Antigravity usage needs agy 1.5.30 or newer for the active unified session (found 1.5.27). Run `agy update` to show accurate quota.',
    'Antigravity usage needs agy ${minVersion} or newer for the active unified session (found ${detectedVersion}). Run \\`agy update\\` to show accurate quota.'
  ],
  [
    '../../../shared/agent-usage/rate-limits/zcode-plan-diagnostic.ts',
    'zcodeUnsupportedRules',
    'Custom rules in ZCode keep Orca from reading your plan. Save the plan API key below.'
  ],
  [
    '../service/sibling-providers/zcode-usage.ts',
    'zcodeAccountChanged',
    'ZCode Coding Plan account changed during refresh'
  ]
]

/** Values the host put into a templated sentence; each must survive translation. */
const PARAMS = [
  'Ubuntu-24.04',
  '@work-user',
  '@personal-user',
  '502',
  'TypeError',
  'spawn agy ENOENT',
  'quota service down',
  '1.1.11',
  '1.0.9',
  '1.5.30',
  '1.5.27'
]

type Catalog = Record<string, unknown>

function readJson(path: string): Catalog {
  return JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'))
}

function isCatalog(value: unknown): value is Catalog {
  return typeof value === 'object' && value !== null
}

function lookup(catalog: Catalog, key: string): string | undefined {
  const value = key
    .split('.')
    .reduce<unknown>((node, part) => (isCatalog(node) ? node[part] : undefined), catalog)
  return typeof value === 'string' ? value : undefined
}

function translatorFor(catalog: Catalog) {
  return (key: string, fallback: string, options?: object): string =>
    (lookup(catalog, key) ?? fallback).replace(/\{\{(\w+)\}\}/g, (_, name: string) =>
      String(isCatalog(options) ? options[name] : undefined)
    )
}

const fullKey = (key: string): string => `auto.lib.rateLimits.errors.${key}`

describe('rate-limit provider error catalog C', () => {
  it.each(CASES)('%s pins %s', (file, key, message, source = message) => {
    expect(readFileSync(new URL(file, import.meta.url), 'utf8')).toContain(source)
    expect(getKnownRateLimitErrorKey(message)).toBe(fullKey(key))
  })

  it('covers every catalog C entry', () => {
    expect(new Set(CASES.map(([, key]) => fullKey(key)))).toEqual(
      new Set(KNOWN_RATE_LIMIT_ERRORS_C.map((entry) => entry.key))
    )
  })

  it.each([
    ['desktop', '../../../renderer/src/i18n/locales'],
    ['mobile', '../../../../mobile/src/i18n/locales']
  ])('renders byte-identical English and translated zh-Hant on %s', (_surface, dir) => {
    const english = translatorFor(readJson(`${dir}/en.json`))
    const zhHant = readJson(`${dir}/zh-Hant.json`)
    for (const [, key, message] of CASES) {
      expect(formatRateLimitUserFacingError(message, english), key).toBe(message)
      expect(lookup(zhHant, fullKey(key)), key).toBeDefined()
      const translated = formatRateLimitUserFacingError(message, translatorFor(zhHant))
      expect(translated, key).not.toBe(message)
      expect(translated, key).not.toMatch(/undefined|\{\{/)
      for (const param of PARAMS.filter((value) => message.includes(value))) {
        expect(translated, key).toContain(param)
      }
    }
  })

  it('translates an entitlement verdict instead of passing the host English through', () => {
    const catalog = readJson('../../../renderer/src/i18n/locales/zh-Hant.json')
    const error = 'Muse usage is unavailable. This account has no Muse subscription allowance.'
    const usage = { provider: 'muse', error, usageMetadata: { failureKind: 'no-subscription' } }
    expect(getProviderUsageErrorMessage(usage, translatorFor(catalog))).toBe(
      lookup(catalog, fullKey('museNoAllowance'))
    )
    expect(getProviderUsageErrorMessage(usage, (_key, fallback) => fallback)).toBe(error)
  })
})
