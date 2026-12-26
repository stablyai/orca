import {
  BROWSER_EXPECT_URL_RUNTIME_CAPABILITY,
  BROWSER_FLOATING_WORKSPACE_RUNTIME_CAPABILITY
} from '../../shared/browser/runtime/browser-runtime-capabilities'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../shared/workspace/identity/floating-workspace-id'
import type { RuntimeStatus } from '../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { getPresentStringFlag } from '../arguments/flags'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { normalizeBrowserPageReference } from '../tab-reference/copied-tab-reference'
import {
  assertLocalCwdWorktreeSelector,
  isLocalEnvironmentSelector,
  LOCAL_ENVIRONMENT
} from '../hosts/local-environment-selector'
import { quoteCliCommandArgument } from '../arguments/shell-command-quote'
import { hasStructuredSessionMarker } from '../../shared/agent-launch/environment/structured-session-marker'
import { readInjectedAgentSessionId } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import {
  getBrowserWorktreeSelector,
  normalizeWorktreeSelectorForCaller,
  resolveCurrentWorktreeSelector
} from '../workspace-selection/workspace-selector'

type BrowserCliTarget = {
  worktree?: string
  page?: string
  expectUrl?: string
}

export async function getBrowserCommandTarget(
  flags: Map<string, string | boolean>,
  cwd: string,
  client: RuntimeClient,
  options: { requiredExpectUrlCapability?: string; runtimeCapabilities?: readonly string[] } = {}
): Promise<BrowserCliTarget> {
  const pageFlag = getPresentStringFlag(flags, 'page')
  const expectUrl = await getEnforceableExpectUrl(
    flags,
    client,
    options.requiredExpectUrlCapability,
    options.runtimeCapabilities
  )
  const target = await getBrowserPageTarget(flags, pageFlag, cwd, client)
  return expectUrl === undefined ? target : { ...target, expectUrl }
}

// Older runtimes drop unknown params and would act unguarded, so refuse before sending.
async function getEnforceableExpectUrl(
  flags: Map<string, string | boolean>,
  client: RuntimeClient,
  requiredCapability: string = BROWSER_EXPECT_URL_RUNTIME_CAPABILITY,
  runtimeCapabilities?: readonly string[]
): Promise<string | undefined> {
  // An empty value, like an unset shell variable, must fail rather than run unguarded.
  const expectUrl = getPresentStringFlag(flags, 'expect-url')
  if (expectUrl === undefined) {
    return undefined
  }
  const capabilities =
    runtimeCapabilities ?? (await client.call<RuntimeStatus>('status.get')).result.capabilities
  if (!capabilities?.includes(requiredCapability)) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'This Orca runtime cannot check --expect-url yet. Update Orca on it or drop the flag.'
    )
  }
  return expectUrl
}

// Why refuse before sending: runtimes older than browser.floating-workspace.v1 answer the Floating
// Workspace selector with selector_not_found (#36050), and a desktop with the panel disabled could
// not mount the tab. Nothing here falls back to a worktree: --floating names one workspace only.
export async function getFloatingWorkspaceTarget(
  flags: Map<string, string | boolean>,
  client: RuntimeClient
): Promise<string | undefined> {
  if (!flags.has('floating')) {
    return undefined
  }
  if (getPresentStringFlag(flags, 'worktree') !== undefined) {
    throw new RuntimeClientError(
      'invalid_argument',
      '--floating already names the Floating Workspace, so drop --worktree or drop --floating.'
    )
  }
  const status = await client.call<RuntimeStatus>('status.get')
  if (!status.result.capabilities?.includes(BROWSER_FLOATING_WORKSPACE_RUNTIME_CAPABILITY)) {
    const host = client.environmentSelector ? ` on ${client.environmentSelector}` : ''
    throw new RuntimeClientError(
      'incompatible_runtime',
      status.result.floatingWorkspaceEnabled
        ? `This Orca host${host} cannot open Floating Workspace browser tabs yet. Update Orca on it or drop --floating.`
        : `Floating Workspace browser tabs are unavailable${host || ' on this Orca host'}. Enable Settings → Floating Workspace (update Orca if it is already enabled), or drop --floating.`
    )
  }
  return `id:${FLOATING_TERMINAL_WORKTREE_ID}`
}

/** Unscoped commands fall back to the tab a person is looking at, so remote callers and chat agents must name their target. */
export async function getScopedBrowserWorktreeSelector(
  flags: Map<string, string | boolean>,
  cwd: string,
  client: RuntimeClient
): Promise<string | undefined> {
  const floating = await getFloatingWorkspaceTarget(flags, client)
  if (floating !== undefined) {
    return floating
  }
  const worktree = await getBrowserWorktreeSelector(flags, cwd, client)
  if (worktree !== undefined) {
    return worktree
  }
  // Why: chat agents have no terminal workspace (#41282), so outside a workspace folder they would drive the user's tab.
  if (!client.isRemote && (hasStructuredSessionMarker() || readInjectedAgentSessionId())) {
    const localPin = isLocalEnvironmentSelector(flags.get('environment'))
      ? ` --environment ${LOCAL_ENVIRONMENT}`
      : ''
    throw new RuntimeClientError(
      'invalid_argument',
      'This browser command names no workspace or page, so it would act on the tab the user is looking at. Nothing was sent.',
      {
        nextSteps: [
          `Run it from your workspace folder or pass --worktree <selector>; page commands also take --page <browserPageId> from \`orca browser tab list${localPin} --json\`.`
        ]
      }
    )
  }
  if (client.isRemote) {
    const environment = client.environmentSelector
    const remote = environment
      ? ` --environment ${quoteCliCommandArgument(environment)}`
      : ' --pairing-code <the same code>'
    throw new RuntimeClientError(
      'invalid_argument',
      'Remote browser commands need --page <browserPageId> or a server-side --worktree <selector> (not `all`); without one they would act on the tab the user is looking at. Nothing was sent.',
      {
        nextSteps: [
          `Find the page with \`orca browser tab list${remote} --json\` and pass its browserPageId as --page.`
        ]
      }
    )
  }
  return worktree
}

async function getBrowserPageTarget(
  flags: Map<string, string | boolean>,
  pageFlag: string | undefined,
  cwd: string,
  client: RuntimeClient
): Promise<BrowserCliTarget> {
  const floating = await getFloatingWorkspaceTarget(flags, client)
  if (!pageFlag) {
    return { worktree: floating ?? (await getScopedBrowserWorktreeSelector(flags, cwd, client)) }
  }
  const page = normalizeBrowserPageReference(pageFlag)

  const explicitWorktree = getPresentStringFlag(flags, 'worktree')
  if (!explicitWorktree || explicitWorktree === 'all') {
    // --floating with --page keeps the workspace check instead of silently dropping it.
    return floating ? { page, worktree: floating } : { page }
  }
  if (explicitWorktree === 'active' || explicitWorktree === 'current') {
    assertLocalCwdWorktreeSelector(explicitWorktree, client)
    return { page, worktree: await resolveCurrentWorktreeSelector(cwd, client) }
  }
  return {
    page,
    worktree: await normalizeWorktreeSelectorForCaller(explicitWorktree, cwd, client)
  }
}
