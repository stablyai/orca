import { useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreEntry, useAppStoreFieldsWhen, useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'
import { repoMatchesHostIdentity } from '@/store/repos/repo-host-identity'
import { findKnownWorktreeById } from '@/store/slices/worktrees/listing/detected-worktree-meta'
import { Button } from '../ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger
} from '../ui/dropdown-menu'
import {
  agentAccountPinChoices,
  useHostAgentAccounts
} from '../provider-accounts/agent-account-pin/use-host-agent-accounts'
import {
  agentAccountPinField,
  type AgentAccountPinAgent
} from '../../../../shared/agent-accounts/agent-account-pin'
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { getRepoIdFromWorktreeId } from '../../../../shared/worktree/id'
import { getRepoHostIdentityForParts } from '../../../../shared/repository/repo-host-identity'
import type { AgentPickerEntry } from '../../../../shared/agent-launch/picker/agent-launch-picker'

const FOLLOW_SELECTION = '__selection__'

// The tab bar's picker names only the workspace; its id carries the project's.
function draftRepoId(entry: AgentPickerEntry): string | undefined {
  const worktreeId = entry.draftTarget?.worktreeId
  return entry.draftTarget?.repoId ?? (worktreeId ? getRepoIdFromWorktreeId(worktreeId) : undefined)
}

/** The store key of this entry's project account save, which holds its launches until it lands. */
export function projectAccountSaveKey(entry: AgentPickerEntry): string | null {
  const repoId = draftRepoId(entry)
  const hostId = entry.draftTarget?.executionHostId
  return repoId && hostId ? getRepoHostIdentityForParts(repoId, hostId) : null
}

/** A project's Claude or Codex account. */
export function ProjectAccountRow({
  entry,
  disabled
}: {
  entry: AgentPickerEntry
  disabled?: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const saveKey = projectAccountSaveKey(entry)
  const save = useAppStoreEntry('projectAccountPinSaves', saveKey)
  const saving = save === 'saving'
  const failed = save === 'failed'
  const setSave = (next: 'saving' | 'failed' | null) =>
    saveKey && appStoreActions.setProjectAccountPinSave(saveKey, next)
  const agent: AgentAccountPinAgent | null =
    entry.agent === 'claude' || entry.agent === 'codex' ? entry.agent : null
  const draftWorktreeId = entry.draftTarget?.worktreeId
  const repoId = draftRepoId(entry)
  const repoHostId = entry.draftTarget?.executionHostId
  // The draft names its project's host; route by that owner, never by the focused host.
  const repo = useAppStoreKey('repos', (repos) =>
    repoId && repoHostId
      ? repos.find((candidate) => repoMatchesHostIdentity(candidate, repoId, repoHostId))
      : undefined
  )
  const launchHostId = repo ? getRepoExecutionHostId(repo) : undefined
  // Worktree ids repeat across hosts; the pin that applies is the one on the launch's host.
  const workspacePin = useAppStoreFieldsWhen(
    Boolean(agent && draftWorktreeId && launchHostId),
    [
      'worktreesByRepo',
      'folderWorkspaces',
      'repos',
      'projectGroups',
      'detectedWorktreesByRepo',
      'floatingWorkspacePath'
    ],
    (s) =>
      agent && draftWorktreeId
        ? findKnownWorktreeById(s, draftWorktreeId, launchHostId)?.[agentAccountPinField(agent)]
        : undefined,
    undefined
  )
  const updateRepo = appStoreActions.updateRepo
  const accounts = useHostAgentAccounts(
    agent,
    repo && launchHostId ? { hostId: launchHostId, path: repo.path } : null
  )
  const storedPin = agent && repo ? repo[agentAccountPinField(agent)] : undefined
  // A pin to a removed account refuses launches, so its menu stays even with no saved accounts.
  if (!agent || !repo || !accounts || (accounts.choices.length === 0 && !storedPin)) {
    return null
  }
  const field = agentAccountPinField(agent)
  const choices = agentAccountPinChoices(accounts)
  const pinned = choices.find((choice) => choice.id === storedPin)
  const removedLabel = t('accounts.pin.removedAccount', 'Removed account')
  const selected = storedPin ?? FOLLOW_SELECTION
  // A new pick keeps the menu open until it saves, so a failure shows here.
  const keepOpenUntilSaved = (value: string) => (event: Event) => {
    if (value !== selected) {
      event.preventDefault()
    }
  }
  const workspaceAccount = workspacePin
    ? (choices.find((choice) => choice.id === workspacePin) ?? { label: removedLabel })
    : undefined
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
      <DropdownMenu
        open={open}
        onOpenChange={(next) => {
          setOpen(next)
          // A failure from a picker closed meanwhile shows once the menu reopens.
          if (!next && failed) {
            setSave(null)
          }
        }}
      >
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
              {workspaceAccount?.label ??
                (storedPin ? (pinned?.label ?? removedLabel) : followLabel)}
            </span>
            <ChevronDown className="size-3 shrink-0" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" collisionPadding={8} className="w-72">
          <DropdownMenuRadioGroup
            value={selected}
            onValueChange={(value) => {
              if (saving || value === selected) {
                return
              }
              setSave('saving')
              void updateRepo(
                repo.id,
                { [field]: value === FOLLOW_SELECTION ? null : value },
                { hostId: getRepoExecutionHostId(repo) }
              )
                .catch(() => false)
                .then((saved) => {
                  setSave(saved ? null : 'failed')
                  setOpen(!saved)
                })
            }}
          >
            <DropdownMenuRadioItem
              value={FOLLOW_SELECTION}
              disabled={saving}
              onSelect={keepOpenUntilSaved(FOLLOW_SELECTION)}
            >
              {followLabel}
            </DropdownMenuRadioItem>
            {storedPin && !pinned ? (
              <DropdownMenuRadioItem value={storedPin} disabled>
                {removedLabel}
              </DropdownMenuRadioItem>
            ) : null}
            {choices.map((choice) => (
              <DropdownMenuRadioItem
                key={choice.id}
                value={choice.id}
                disabled={saving}
                onSelect={keepOpenUntilSaved(choice.id)}
              >
                <span className="truncate">{choice.label}</span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
          {failed ? (
            <p role="alert" className="px-2 pt-1.5 text-xs text-destructive">
              {t(
                'agentPicker.projectAccountSaveFailed',
                'Could not save the account. Pick it again to retry.'
              )}
            </p>
          ) : null}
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
