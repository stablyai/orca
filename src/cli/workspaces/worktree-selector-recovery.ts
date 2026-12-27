import { parseWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { isWorktreeSelectorGitNotFoundData } from '../../shared/worktree/catalog/worktree-scan-failure'
import { describeRemoteServerSelection, followUpServerFlag } from '../hosts/remote-server-selection'
import type { CliErrorContext } from '../output/cli-error-context'
import { RuntimeClientError } from '../runtime/connection/types'
import { attachCliErrorData } from './worktree-setup-decision-recovery'

// The runtime omits the typed selector from not-found errors; add it and its grammar at the CLI boundary.

export const WORKTREE_SELECTOR_FORMS = [
  'id:<repo-id>::<absolute-path>',
  'folder:<folder-id>',
  'path:<absolute-path>',
  'name:<display-name>',
  'branch:<branch>',
  'identity:<identity-key>',
  'issue:<number>',
  'current',
  'active'
] as const

export type WorktreeSelectorRecovery = {
  selector: string
  validSelectorForms: readonly string[]
  suggestions: readonly string[]
  nextSteps: readonly string[]
}

const PREFIXES = ['id:', 'folder:', 'path:', 'name:', 'branch:', 'identity:', 'issue:']

function suggestForms(selector: string): string[] {
  if (parseWorkspaceKey(selector.replace(/^id:/, ''))?.type === 'folder') {
    // A folder id is complete on its own; only listing can show the right one.
    return []
  }
  if (selector.startsWith('id:')) {
    // A worktree id is `<repo-id>::<path>`; the repo id alone names no checkout.
    return selector.includes('::')
      ? []
      : [`id:${selector.slice(3)}::<absolute-path>`, 'path:<absolute-path>']
  }
  if (PREFIXES.some((prefix) => selector.startsWith(prefix))) {
    return []
  }
  return selector.startsWith('/') || /^[A-Za-z]:[\\/]/.test(selector)
    ? [`path:${selector}`]
    : [`id:${selector}::<absolute-path>`, `name:${selector}`, `branch:${selector}`]
}

type WorktreeTarget = Pick<CliErrorContext, 'worktreeServerFlag' | 'remoteServer'>

function worktreeListing({ worktreeServerFlag, remoteServer }: WorktreeTarget): string {
  const flag = worktreeServerFlag ?? remoteServer?.flag
  const command = `\`orca worktree ps${flag ? ` ${flag}` : ''} --json\``
  if (flag) {
    return command
  }
  return remoteServer
    ? `${command} on the server selected by ${remoteServer.label}`
    : `${command} (add \`--environment <id>\` for a workspace in another environment)`
}

export function worktreeSetSelectorNextSteps(
  worktree: string,
  parent: string,
  flags: ReadonlyMap<string, string | boolean>
): string[] {
  const listing = worktreeListing({
    worktreeServerFlag: followUpServerFlag(flags),
    remoteServer: describeRemoteServerSelection(flags)
  })
  const suggestions = (flag: string, value: string) => {
    const forms = suggestForms(value)
    return forms.length ? [`Did you mean ${forms.join(', ')} for ${flag}?`] : []
  }
  return [
    `Orca could not find the worktree selector "${worktree}" or the parent selector "${parent}". The server did not identify which selector failed.`,
    ...suggestions('--worktree', worktree),
    ...suggestions('--parent-worktree', parent),
    `Check both selectors with ${listing}.`
  ]
}

export function worktreeSelectorRecovery(
  selector: string,
  errorData?: unknown,
  context: WorktreeTarget = {}
): WorktreeSelectorRecovery | undefined {
  // Creation modes name no workspace, so selector forms would not help.
  if (selector === 'new-child' || selector === 'new-top-level') {
    return undefined
  }
  // A worker-start refusal names its failing flag; older servers name none, so --worktree is assumed.
  if (
    isWorktreeSelectorGitNotFoundData(errorData) ||
    (errorData &&
      typeof errorData === 'object' &&
      'flag' in errorData &&
      errorData.flag !== '--worktree')
  ) {
    return undefined
  }
  const suggestions = suggestForms(selector)
  return {
    selector,
    validSelectorForms: WORKTREE_SELECTOR_FORMS,
    suggestions,
    nextSteps: [
      `No Orca workspace matched the worktree selector "${selector}".`,
      ...(suggestions.length > 0 ? [`Did you mean: ${suggestions.join(', ')}`] : []),
      `Valid selector forms: ${WORKTREE_SELECTOR_FORMS.join(', ')}.`,
      `List the exact values, folder workspaces included, with ${worktreeListing(context)}. A bare repository id is not a worktree id.`
    ]
  }
}

export async function withWorktreeSelectorRecovery<T>(
  pending: Promise<T>,
  nextSteps: readonly string[],
  selector?: string
): Promise<T> {
  try {
    return await pending
  } catch (error) {
    if (
      !nextSteps.length ||
      !(error instanceof RuntimeClientError) ||
      error.code !== 'selector_not_found' ||
      isWorktreeSelectorGitNotFoundData(error.data)
    ) {
      throw error
    }
    const data = error.data && typeof error.data === 'object' ? error.data : {}
    const previousSteps =
      'nextSteps' in data && Array.isArray(data.nextSteps)
        ? data.nextSteps.filter((step: unknown): step is string => typeof step === 'string')
        : []
    throw attachCliErrorData(error, {
      ...data,
      ...(selector ? { selector } : {}),
      validSelectorForms: WORKTREE_SELECTOR_FORMS,
      nextSteps: [...nextSteps, ...previousSteps]
    })
  }
}

export const parentCwdNextSteps = (selector?: string): string[] => [
  `The parent selector "${selector}" could not be resolved. Run from an Orca-managed worktree or pass an explicit parent selector.`
]
