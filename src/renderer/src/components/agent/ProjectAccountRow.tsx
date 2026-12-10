import { ChevronDown } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { repoMatchesHostIdentity } from '@/store/repos/repo-host-identity'
import { Button } from '../ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger
} from '../ui/dropdown-menu'
import { useHostAgentAccounts } from '../provider-accounts/agent-account-pin/use-host-agent-accounts'
import {
  agentAccountPinField,
  type AgentAccountPinAgent
} from '../../../../shared/agent-accounts/agent-account-pin'
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { getRepoIdFromWorktreeId } from '../../../../shared/worktree/id'
import type { AgentPickerEntry } from '../../../../shared/agent-launch/picker/agent-launch-picker'

const FOLLOW_SELECTION = '__selection__'

/** The account a project's Claude or Codex sessions launch under, saved on the project. */
export function ProjectAccountRow({
  entry,
  disabled
}: {
  entry: AgentPickerEntry
  disabled?: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const agent: AgentAccountPinAgent | null =
    entry.agent === 'claude' || entry.agent === 'codex' ? entry.agent : null
  // The tab bar's picker names only the workspace; its id carries the project's.
  const draftWorktreeId = entry.draftTarget?.worktreeId
  const repoId =
    entry.draftTarget?.repoId ??
    (draftWorktreeId ? getRepoIdFromWorktreeId(draftWorktreeId) : undefined)
  const repoHostId = entry.draftTarget?.executionHostId
  // The draft names its project's host; route by that owner, never by the focused host.
  const repo = useAppStore((s) =>
    repoId && repoHostId
      ? s.repos.find((candidate) => repoMatchesHostIdentity(candidate, repoId, repoHostId))
      : undefined
  )
  const workspacePin = useAppStore((s) =>
    agent && draftWorktreeId
      ? s.getKnownWorktreeById(draftWorktreeId)?.[agentAccountPinField(agent)]
      : undefined
  )
  const updateRepo = useAppStore((s) => s.updateRepo)
  const accounts = useHostAgentAccounts(
    agent,
    repo ? { hostId: getRepoExecutionHostId(repo), path: repo.path } : null
  )
  if (!agent || !repo || !accounts || accounts.choices.length === 0) {
    return null
  }
  const field = agentAccountPinField(agent)
  const pinned = accounts.choices.find((choice) => choice.id === repo[field])
  const workspaceAccount = accounts.choices.find((choice) => choice.id === workspacePin)
  const followLabel = accounts.activeLabel
    ? t('accounts.pin.followActive', 'Active account ({{account}})', {
        account: accounts.activeLabel
      })
    : t('accounts.pin.followActiveDefault', 'Active account')
  return (
    <div className="flex min-h-7 min-w-0 shrink-0 items-center justify-between gap-3 px-3 py-1.5">
      <span className="text-xs text-muted-foreground">
        {t('agentPicker.projectAccount', 'Account')}
      </span>
      <DropdownMenu>
        <DropdownMenuTrigger asChild disabled={disabled}>
          <Button
            type="button"
            variant="outline"
            size="xs"
            aria-label={t('agentPicker.projectAccountLabel', '{{agent}} account for this project', {
              agent: entry.label
            })}
            className="min-w-0 max-w-full"
          >
            <span className="truncate text-xs">
              {workspaceAccount?.label ?? pinned?.label ?? followLabel}
            </span>
            <ChevronDown className="size-3 shrink-0" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" collisionPadding={8} className="w-72">
          <DropdownMenuRadioGroup
            value={pinned?.id ?? FOLLOW_SELECTION}
            onValueChange={(value) => {
              void updateRepo(
                repo.id,
                { [field]: value === FOLLOW_SELECTION ? null : value },
                { hostId: getRepoExecutionHostId(repo) }
              )
            }}
          >
            <DropdownMenuRadioItem value={FOLLOW_SELECTION}>{followLabel}</DropdownMenuRadioItem>
            {accounts.choices.map((choice) => (
              <DropdownMenuRadioItem key={choice.id} value={choice.id}>
                <span className="truncate">{choice.label}</span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
          <p className="px-2 pt-1.5 pb-1 text-xs text-muted-foreground">
            {workspaceAccount
              ? t(
                  'agentPicker.projectAccountWorkspaceHint',
                  'Saved for this project. This workspace uses {{account}}, set in its details.',
                  { account: workspaceAccount.label }
                )
              : t(
                  'agentPicker.projectAccountHint',
                  'Saved for this project. New sessions here use it, in a terminal or a chat.'
                )}
          </p>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}
