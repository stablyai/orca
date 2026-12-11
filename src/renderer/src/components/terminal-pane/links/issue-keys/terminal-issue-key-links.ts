import type { ILink, ILinkProvider, Terminal } from '@xterm/xterm'
import { toast } from 'sonner'
import { useAppStore } from '@/store/index'
import { translate } from '@/i18n/i18n'
import {
  openOwnedHttpLink,
  type HttpLinkSourceOwner
} from '@/lib/browser/navigation/http-link-routing'
import type { HttpLinkAction } from '@/lib/browser/navigation/http-link-destinations'
import { linearGetIssueForTarget } from '@/runtime/linear/runtime-linear-issue-client'
import { jiraGetIssueForTarget } from '@/runtime/jira/runtime-jira-detail-client'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'
import { buildLinearIssueUrl } from '../../../../../../shared/linear/links'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { buildTaskSourceContextFromRepo } from '../../../../../../shared/work-items/task-source-context'
import { getRepoIdFromWorktreeId } from '../../../../../../shared/worktree/id'
import { extractTerminalIssueKeyLinks } from '../../../../../../shared/terminal/links/terminal-issue-key-links'
import {
  buildWrappedLogicalLine,
  rangeForParsedFileLink
} from '../../../../../../shared/terminal/links/wrapped-terminal-link-ranges'
import {
  isTerminalLinkDirectActivation,
  isTerminalOwnedLinkGesture
} from '../gestures/terminal-link-activation'
import {
  requestTerminalLinkAction,
  type TerminalLinkActionContext
} from '../terminal-link-action-request'
import { readTerminalIssueKeyIndex, type TerminalIssueKeyTarget } from './terminal-issue-key-index'

type TerminalIssueKeyLinkProviderDeps = {
  getTerminal: () => Terminal | null
  getWorktreeId: () => string | null
  getRuntimeEnvironmentId: () => string | null
  getSourceOwner: () => HttpLinkSourceOwner
  linkTooltip: HTMLElement
  getLinkActionContext?: () => TerminalLinkActionContext | null
}

function issueWebUrl(key: string, target: TerminalIssueKeyTarget): string | null {
  if (target.provider === 'linear') {
    return buildLinearIssueUrl({
      identifier: key,
      organizationUrlKey: target.organizationUrlKey
    })
  }
  return target.siteUrl
    ? `${target.siteUrl.replace(/\/+$/, '')}/browse/${encodeURIComponent(key)}`
    : null
}

function showIssueNotFound(key: string): void {
  toast.error(
    translate('auto.components.terminal.pane.issueKeyLinks.notFound', 'Could not open {{key}}', {
      key
    })
  )
}

type IssueOwner = {
  host: RuntimeClientTarget
  worktreeId: string | null
  sourceOwner: HttpLinkSourceOwner
}

// Why the pane's repo: the task page must read the issue from the host whose tracker the terminal saw.
function taskSourceContextFor(owner: IssueOwner, provider: 'linear' | 'jira') {
  const repoId = owner.worktreeId ? getRepoIdFromWorktreeId(owner.worktreeId) : null
  const repo = repoId ? useAppStore.getState().repos.find((r) => r.id === repoId) : undefined
  return repo ? buildTaskSourceContextFromRepo({ provider, projectId: repo.id, repo }) : null
}

async function openIssueInOrca(
  key: string,
  target: TerminalIssueKeyTarget,
  owner: IssueOwner
): Promise<void> {
  const { openTaskPage } = useAppStore.getState()
  try {
    if (target.provider === 'linear') {
      const issue = await linearGetIssueForTarget(owner.host, key, target.workspaceId)
      if (issue) {
        openTaskPage({
          taskSource: 'linear',
          openLinearIssue: issue,
          openLinearSourceContext: taskSourceContextFor(owner, 'linear')
        })
        return
      }
    } else {
      const issue = await jiraGetIssueForTarget(owner.host, key, target.siteId)
      if (issue) {
        openTaskPage({
          taskSource: 'jira',
          openJiraIssue: issue,
          openJiraSourceContext: taskSourceContextFor(owner, 'jira')
        })
        return
      }
    }
  } catch (error: unknown) {
    console.warn('[terminal-issue-key] issue read failed:', error)
  }
  showIssueNotFound(key)
}

function openIssueInBrowser(key: string, target: TerminalIssueKeyTarget, owner: IssueOwner) {
  const url = issueWebUrl(key, target)
  if (url) {
    openOwnedHttpLink(url, { worktreeId: owner.worktreeId, sourceOwner: owner.sourceOwner })
  } else {
    showIssueNotFound(key)
  }
}

function issueKeyActions(
  key: string,
  target: TerminalIssueKeyTarget,
  owner: IssueOwner
): { primary: HttpLinkAction; alternate: HttpLinkAction } {
  const orca: HttpLinkAction = {
    label: translate(
      'auto.components.terminal.pane.issueKeyLinks.openInOrca',
      'Open issue in Orca'
    ),
    run: () => openIssueInOrca(key, target, owner)
  }
  const browser: HttpLinkAction = {
    external: true,
    label: translate(
      'auto.components.terminal.pane.issueKeyLinks.openInBrowser',
      'Open in browser'
    ),
    run: () => openIssueInBrowser(key, target, owner)
  }
  const preferBrowser = useAppStore.getState().settings?.terminalIssueKeyLinkDefault === 'browser'
  return preferBrowser
    ? { primary: browser, alternate: orca }
    : { primary: orca, alternate: browser }
}

function issueKeyHint(showActions: boolean): string {
  const isMac = navigator.userAgent.includes('Mac')
  return showActions
    ? translate(
        'auto.components.terminal.pane.issueKeyLinks.hintWithActions',
        'Click for actions or {{modifier}}+click to open',
        { modifier: isMac ? '⌘' : 'Ctrl' }
      )
    : translate('auto.components.terminal.pane.issueKeyLinks.hint', '{{modifier}}+click to open', {
        modifier: isMac ? '⌘' : 'Ctrl'
      })
}

export function createTerminalIssueKeyLinkProvider(
  deps: TerminalIssueKeyLinkProviderDeps
): ILinkProvider {
  return {
    provideLinks: (bufferLineNumber, callback) => {
      const terminal = deps.getTerminal()
      const logicalLine = terminal
        ? buildWrappedLogicalLine(terminal.buffer.active, bufferLineNumber)
        : null
      if (!terminal || !logicalLine || !logicalLine.text.includes('-')) {
        callback(undefined)
        return
      }
      const host = runtimeTargetForOwnerEnvironment(deps.getRuntimeEnvironmentId())
      const index = readTerminalIssueKeyIndex(host)
      const links = extractTerminalIssueKeyLinks(logicalLine.text, index.hasPrefix)
        .map((parsed): ILink | null => {
          const range = rangeForParsedFileLink(logicalLine, parsed.startIndex, parsed.endIndex)
          const target = index.resolve(parsed.prefix)
          if (!range || !target) {
            return null
          }
          return {
            range,
            text: parsed.key,
            activate: (event) => {
              if (!isTerminalOwnedLinkGesture(event)) {
                return
              }
              const actions = issueKeyActions(parsed.key, target, {
                host,
                worktreeId: deps.getWorktreeId(),
                sourceOwner: deps.getSourceOwner()
              })
              let handled = false
              if (isTerminalLinkDirectActivation(event)) {
                event?.preventDefault()
                void actions.primary.run()
                handled = true
              } else {
                handled = requestTerminalLinkAction(event, deps.getLinkActionContext?.(), {
                  destination: parsed.key,
                  kind: 'task',
                  ...actions
                })
              }
              if (handled) {
                terminal.clearSelection()
              }
            },
            hover: () => {
              const showActions = deps.getLinkActionContext
                ? deps.getLinkActionContext() !== null
                : true
              deps.linkTooltip.textContent = `${parsed.key} (${issueKeyHint(showActions)})`
              deps.linkTooltip.style.display = ''
            },
            leave: () => {
              deps.linkTooltip.style.display = 'none'
            }
          }
        })
        .filter((link): link is ILink => link !== null)
      callback(links.length > 0 ? links : undefined)
    }
  }
}
