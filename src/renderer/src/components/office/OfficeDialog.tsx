import React, { useEffect, useId, useMemo, useState } from 'react'
import { Bot } from 'lucide-react'
import { toast } from 'sonner'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import { ensureDetectedAgentsForWorktree } from '@/lib/agent-session/launch/inventory/agent-detection-target-inventory'
import { useAppStore } from '@/store/index'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { useTranslate } from '@/i18n/use-translate'
import { formatAgentTypeLabel } from '../../../../shared/agent-status/presentation/agent-type-label'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import {
  isOfficeBotMode,
  MAX_OFFICES,
  type OfficeBotMode,
  type OfficeMember
} from '../../../../shared/offices/office-record'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import { useOfficeBotModeLabel } from './office-bot-mode'
import { deleteOfficeWithUndo } from './office-delete'
import { OfficeRunsInFields } from './OfficeRunsInFields'
import {
  applyRunsInDraft,
  initialRunsInDraft,
  isRunsInDraftComplete,
  type RunsInDraft
} from './office-runs-in-draft'

/** The agent select's value for no override: the bot then runs on the default agent. */
const DEFAULT_BOT_AGENT = 'office-default-agent'
const DEFAULT_AGENTS: readonly TuiAgent[] = ['claude', 'codex']

/** New office, or an office's settings: its agents, the Orca Bot's part, and where it runs. */
export function OfficeDialog(): React.JSX.Element | null {
  const dialog = useAppStore((s) => s.officeDialog)
  return dialog ? (
    <OfficeDialogBody key={dialog.officeId ?? 'new'} officeId={dialog.officeId} />
  ) : null
}

function OfficeDialogBody({ officeId }: { officeId: string | null }): React.JSX.Element {
  const t = useTranslate()
  const office = useAppStore((s) => s.offices.find((candidate) => candidate.id === officeId))
  const setOfficeDialog = useAppStore((s) => s.setOfficeDialog)
  const modeLabel = useOfficeBotModeLabel()
  const nameId = useId()
  const [name, setName] = useState(office?.name ?? t('office.dialog.defaultName', 'New Office'))
  const [members, setMembers] = useState<OfficeMember[]>(
    office?.members ?? DEFAULT_AGENTS.map((agent) => ({ agent, enabled: true }))
  )
  const [botMode, setBotMode] = useState<OfficeBotMode>(office?.bot.mode ?? 'off')
  const [botAgent, setBotAgent] = useState<TuiAgent | undefined>(office?.bot.agent)
  const [runsIn, setRunsIn] = useState<RunsInDraft>(() => {
    const state = useAppStore.getState()
    return initialRunsInDraft(state, office?.runsIn ?? null, state.activeWorktreeId)
  })
  const [saving, setSaving] = useState(false)
  // Installed agents are read from the chosen workspace, or the project's first one while a new one is named.
  const detectionWorktreeId = useAppStore((s) =>
    runsIn.workspace.kind === 'existing' && runsIn.workspace.id
      ? runsIn.workspace.id
      : ((selectWorktreesByRepo(s) ?? {})[runsIn.repoId]?.[0]?.id ?? null)
  )
  const [detected, setDetected] = useState<readonly TuiAgent[]>([])
  const close = (): void => setOfficeDialog(null)

  useEffect(() => {
    let live = true
    void ensureDetectedAgentsForWorktree(useAppStore.getState(), detectionWorktreeId).then(
      (agents) => live && setDetected(agents),
      () => {}
    )
    return () => {
      live = false
    }
  }, [detectionWorktreeId])

  // Installed agents first, then any member this workspace no longer reports.
  const agentChoices = useMemo(() => {
    const list = [...detected]
    for (const member of members) {
      if (!list.includes(member.agent)) {
        list.push(member.agent)
      }
    }
    return list
  }, [detected, members])

  const memberOf = (agent: TuiAgent): OfficeMember | undefined =>
    members.find((member) => member.agent === agent)
  const toggleMember = (agent: TuiAgent, on: boolean): void =>
    setMembers((current) =>
      on
        ? current.some((member) => member.agent === agent)
          ? current
          : [...current, { agent, enabled: true }]
        : current.filter((member) => member.agent !== agent)
    )

  const canSave = name.trim().length > 0 && isRunsInDraftComplete(runsIn) && !saving
  const save = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault()
    if (!canSave) {
      return
    }
    const atLimit = t(
      'office.dialog.atLimit',
      'Orca keeps up to {{count}} offices. Delete one to create another.',
      { count: MAX_OFFICES }
    )
    // Checked before Runs in creates anything, so a refused office leaves no new groups or worktrees.
    if (!office && useAppStore.getState().offices.length >= MAX_OFFICES) {
      toast.error(atLimit)
      return
    }
    setSaving(true)
    // New project groups, worktrees and task groups are made first, so the office points at them.
    const applied = await applyRunsInDraft(runsIn)
    setSaving(false)
    if (!applied.ok) {
      // Levels created before the failure stay chosen, so saving again does not create them twice.
      setRunsIn(applied.draft)
      toast.error(applied.message)
      return
    }
    const settings = {
      name,
      members,
      bot: { mode: botMode, ...(botAgent ? { agent: botAgent } : {}) },
      runsIn: applied.runsIn
    }
    const state = useAppStore.getState()
    if (office) {
      state.updateOffice(office.id, settings)
    } else {
      const id = state.createOffice(settings)
      if (!id) {
        toast.error(atLimit)
        return
      }
      state.openOffice(id)
    }
    close()
  }

  return (
    <Dialog open onOpenChange={(open) => (open || saving ? undefined : close())}>
      {/* A save in progress creates what Runs in names, so the dialog stays until it finishes. */}
      <DialogContent className="max-w-lg sm:max-w-lg" busy={saving}>
        <DialogHeader>
          <DialogTitle>
            {office
              ? t('office.dialog.editTitle', 'Office Settings')
              : t('office.dialog.createTitle', 'New Office')}
          </DialogTitle>
          <DialogDescription>
            {t(
              'office.dialog.description',
              'Pick the agents that work here and where their sessions run. You can change this later.'
            )}
          </DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={(event) => void save(event)}>
          {/* Locked while saving: the save already holds these values, so later edits would be lost. */}
          <fieldset disabled={saving} className="min-w-0 space-y-4">
            <div className="space-y-1">
              <Label htmlFor={nameId} variant="dialog-field">
                {t('office.dialog.name', 'Name')}
              </Label>
              <Input id={nameId} value={name} onChange={(event) => setName(event.target.value)} />
            </div>

            <div className="space-y-1">
              <Label variant="dialog-field">{t('office.dialog.agents', 'Agents')}</Label>
              <div className="divide-y divide-border overflow-hidden rounded-lg border border-border">
                {agentChoices.map((agent) => {
                  const label = formatAgentTypeLabel(agent)
                  return (
                    <div key={agent} className="flex h-10 items-center gap-2.5 px-3 text-sm">
                      <AgentTypeIcon agentType={agent} size={15} />
                      <span className="min-w-0 flex-1 truncate">{label}</span>
                      <Switch
                        checked={memberOf(agent) !== undefined}
                        aria-label={t('office.dialog.agentSwitch', 'Add {{agent}} to this office', {
                          agent: label
                        })}
                        onCheckedChange={(checked) => toggleMember(agent, checked)}
                      />
                    </div>
                  )
                })}
                <div className="flex min-h-11 flex-wrap items-center gap-2.5 px-3 py-1.5 text-sm">
                  <Bot className="size-4 shrink-0 text-ai-action-accent" aria-hidden />
                  <span className="flex-1">{t('office.panel.bot', 'Orca Bot')}</span>
                  <Select
                    value={botMode}
                    onValueChange={(mode) => isOfficeBotMode(mode) && setBotMode(mode)}
                  >
                    <SelectTrigger
                      size="sm"
                      className="w-32"
                      aria-label={t('office.dialog.botMode', 'Orca Bot mode')}
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {(['off', 'discuss', 'delegate'] as const).map((mode) => (
                        <SelectItem key={mode} value={mode}>
                          {modeLabel(mode)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {botMode !== 'off' ? (
                    <Select
                      value={botAgent ?? DEFAULT_BOT_AGENT}
                      onValueChange={(agent) =>
                        agent === DEFAULT_BOT_AGENT
                          ? setBotAgent(undefined)
                          : isTuiAgent(agent) && setBotAgent(agent)
                      }
                    >
                      <SelectTrigger
                        size="sm"
                        className="w-36"
                        aria-label={t('office.dialog.botAgent', 'Orca Bot agent')}
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value={DEFAULT_BOT_AGENT}>
                          {t('office.dialog.botAgentDefault', 'Default agent')}
                        </SelectItem>
                        {agentChoices.map((agent) => (
                          <SelectItem key={agent} value={agent}>
                            {t('office.dialog.botRunsOn', 'Runs on {{agent}}', {
                              agent: formatAgentTypeLabel(agent)
                            })}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  ) : null}
                </div>
              </div>
              <p className="text-xs text-muted-foreground">
                {botMode === 'delegate'
                  ? t(
                      'office.dialog.botDelegateHelp',
                      'The Orca Bot splits each message and hands the parts to the agents above.'
                    )
                  : botMode === 'discuss'
                    ? t(
                        'office.dialog.botDiscussHelp',
                        'The Orca Bot suggests who does what and waits for you.'
                      )
                    : t(
                        'office.dialog.botOffHelp',
                        'Each message goes straight to the agents that are on.'
                      )}
              </p>
            </div>

            <OfficeRunsInFields value={runsIn} onChange={setRunsIn} />
          </fieldset>

          <DialogFooter className="items-center">
            {office ? (
              <Button
                type="button"
                variant="ghost-destructive"
                className="mr-auto"
                disabled={saving}
                onClick={() => {
                  close()
                  deleteOfficeWithUndo(office)
                }}
              >
                {t('office.row.delete', 'Delete Office')}
              </Button>
            ) : null}
            <Button type="button" variant="outline" disabled={saving} onClick={close}>
              {t('office.dialog.cancel', 'Cancel')}
            </Button>
            <Button type="submit" disabled={!canSave}>
              {office
                ? t('office.dialog.save', 'Save')
                : t('office.dialog.create', 'Create Office')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
