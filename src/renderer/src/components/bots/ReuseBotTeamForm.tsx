import { useId, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useDeferredPending } from '@/components/native-chat/mcp/use-deferred-pending'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { DialogCancel, DialogError } from '@/components/ui/dialog-parts'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useTranslate } from '@/i18n/use-translate'
import { BOT_NAME_MAX_LENGTH } from '../../../../shared/bot-types'
import { BOT_PURPOSE_MAX_LENGTH, BotProposalSeedSchema } from '../../../../shared/bots/bot-proposal'
import { planBotTeamReuse, type BotTeamReuseInput } from '../../../../shared/bots/bot-team-reuse'
import type { Project } from '../../../../shared/project/project-types'
import { botAgentLabel, botErrorText } from './bot-presentation'
import type { createBotTeamReuseRun } from './bot-team-reuse-run'

type ProjectOption = Pick<Project, 'id' | 'displayName'>
type TeamProps = Pick<BotTeamReuseInput, 'bots' | 'groups'> & {
  projects: readonly ProjectOption[]
  summaries: ReadonlyMap<string, string>
  createRun: typeof createBotTeamReuseRun
  onClose: () => void
}

function ProjectField({
  label,
  projects,
  value,
  disabled,
  onChange
}: {
  label: string
  projects: readonly ProjectOption[]
  value: string
  disabled: boolean
  onChange: (id: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const id = useId()
  return (
    <div className="grid min-w-0 gap-1.5">
      <Label variant="dialog-field" htmlFor={id}>
        {label}
      </Label>
      <Select value={value} onValueChange={onChange} disabled={disabled || !projects.length}>
        <SelectTrigger size="sm" id={id} className="w-full min-w-0">
          <SelectValue placeholder={t('bots.reuseTeam.choose', 'Choose a project')} />
        </SelectTrigger>
        <SelectContent>
          {projects.map((project) => (
            <SelectItem key={project.id} value={project.id}>
              {project.displayName}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}

function toggle(ids: Set<string>, id: string): Set<string> {
  const next = new Set(ids)
  if (!next.delete(id)) {
    next.add(id)
  }
  return next
}

export function ReuseBotTeamForm(props: TeamProps): React.JSX.Element {
  const t = useTranslate()
  const prefixId = useId()
  // A refresh can include our own creations. Keep the original preview and runner through retries.
  const [attempt, setAttempt] = useState<{
    snapshot: TeamProps
    run: ReturnType<typeof createBotTeamReuseRun>
  }>()
  const { projects, bots, groups, summaries } = attempt?.snapshot ?? props
  const { createRun, onClose } = props
  const sources = projects.filter(({ id }) => bots.some((bot) => bot.projectId === id))
  const [sourceId, setSourceId] = useState(sources[0]?.id ?? '')
  const [targetId, setTargetId] = useState('')
  const [prefix, setPrefix] = useState('')
  const [excludedBots, setExcludedBots] = useState(new Set<string>())
  const [excludedGroups, setExcludedGroups] = useState(new Set<string>())
  const [purposes, setPurposes] = useState(new Map<string, string>())
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [progress, setProgress] = useState<{ completed: number; total: number }>()
  const inFlight = useRef(false)
  const locked = saving || !!attempt
  const pending = useDeferredPending(saving)
  const source = sources.find(({ id }) => id === sourceId)
  const targets = projects.filter(({ id }) => id !== sourceId)
  const target = targets.find(({ id }) => id === targetId)
  const { preview, plan } = useMemo(() => {
    const input = {
      bots,
      groups,
      sourceProjectId: source?.id ?? '',
      targetProjectId: target?.id ?? '',
      prefix
    }
    const preview = planBotTeamReuse(input)
    if (!excludedBots.size && !excludedGroups.size) {
      return { preview, plan: preview }
    }
    const botIds = preview.bots
      .filter((bot) => !excludedBots.has(bot.sourceId))
      .map((bot) => bot.sourceId)
    const groupIds = preview.groups
      .filter(
        (group) =>
          !excludedGroups.has(group.sourceId) && group.botIds.every((id) => !excludedBots.has(id))
      )
      .map((group) => group.sourceId)
    return { preview, plan: planBotTeamReuse({ ...input, botIds, groupIds }) }
  }, [bots, groups, source?.id, target?.id, prefix, excludedBots, excludedGroups])
  const selectedGroups = new Set(plan.groups.map((group) => group.sourceId))
  const memberNames = new Map(bots.map((bot) => [bot.id, bot.name]))
  const selectedPurposes = new Map<string, string>()
  for (const { sourceId: id } of plan.bots) {
    const purpose = purposes.get(id)?.trim()
    if (purpose) {
      selectedPurposes.set(id, purpose)
    }
  }

  function validationMessage(): string | null {
    if (!source) {
      return t('bots.reuseTeam.noSource', 'Choose a local project that has bots.')
    }
    if (!targets.length) {
      return t('bots.reuseTeam.noTarget', 'Add another local project to reuse this team.')
    }
    if (!plan.bots.length) {
      return t('bots.reuseTeam.noBots', 'Select at least one bot.')
    }
    if (
      Array.from(selectedPurposes.values()).some(
        (purpose) => !BotProposalSeedSchema.safeParse({ purpose }).success
      )
    ) {
      return t('bots.reuseTeam.invalidPurpose', 'Keep each purpose within {{limit}} characters.', {
        limit: BOT_PURPOSE_MAX_LENGTH
      })
    }
    const problem = plan.problems[0]
    if (problem?.kind === 'missing-prefix') {
      return t('bots.reuseTeam.noPrefix', 'Enter a name prefix.')
    }
    if (problem?.kind === 'invalid-name') {
      return t(
        'bots.reuseTeam.invalidName',
        'Use a shorter prefix. Each name must fit on one line within {{limit}} characters.',
        { limit: BOT_NAME_MAX_LENGTH }
      )
    }
    if (problem?.kind === 'name-taken') {
      return t(
        'bots.reuseTeam.taken',
        '“{{name}}” is taken. Change the prefix or deselect this item.',
        { name: problem.name }
      )
    }
    return null
  }

  function chooseTarget(id: string): void {
    setTargetId(id)
    setPrefix(targets.find((project) => project.id === id)?.displayName ?? '')
  }

  const validation = locked ? null : validationMessage()
  async function create(): Promise<void> {
    if (inFlight.current || (!attempt && (validation || plan.problems.length))) {
      return
    }
    inFlight.current = true
    setSaving(true)
    setError('')
    try {
      const current = attempt ?? { snapshot: props, run: createRun(plan, selectedPurposes) }
      setAttempt(current)
      await current.run((completed, total) => setProgress({ completed, total }))
      toast.success(
        t('bots.reuseTeam.success', 'Team created in {{project}}. New bots are paused.', {
          project: target?.displayName
        })
      )
      onClose()
    } catch (cause) {
      setError(botErrorText(cause))
    }
    inFlight.current = false
    setSaving(false)
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) {
          onClose()
        }
      }}
    >
      <DialogContent size="list" scrollable busy={saving}>
        <DialogHeader>
          <DialogTitle>{t('bots.reuseTeam.title', 'Reuse a team')}</DialogTitle>
          <DialogDescription>
            {t(
              'bots.reuseTeam.description',
              'Create paused bots and new groups in another local project. Chats, memories, connections and automations stay in the original project.'
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-2 gap-3">
          <ProjectField
            label={t('bots.reuseTeam.source', 'From project')}
            projects={sources}
            value={source?.id ?? ''}
            disabled={locked}
            onChange={(id) => {
              setSourceId(id)
              chooseTarget('')
              setExcludedBots(new Set())
              setExcludedGroups(new Set())
              setPurposes(new Map())
            }}
          />
          <ProjectField
            label={t('bots.reuseTeam.target', 'To project')}
            projects={targets}
            value={target?.id ?? ''}
            onChange={chooseTarget}
            disabled={locked || !source}
          />
        </div>
        <div className="grid gap-1.5">
          <Label variant="dialog-field" htmlFor={prefixId}>
            {t('bots.reuseTeam.prefix', 'Name prefix')}
          </Label>
          <Input
            id={prefixId}
            className="h-8"
            value={prefix}
            onChange={(event) => setPrefix(event.target.value)}
            disabled={locked || !target}
            placeholder={t('bots.reuseTeam.prefixHint', 'Defaults to the destination project name')}
          />
        </div>
        <Tabs key={sourceId} defaultValue="bots">
          <TabsList size="sm">
            <TabsTrigger value="bots">
              {t('bots.reuseTeam.bots', 'Bots {{selected}}/{{total}}', {
                selected: plan.bots.length,
                total: preview.bots.length
              })}
            </TabsTrigger>
            <TabsTrigger value="groups">
              {t('bots.reuseTeam.groups', 'Groups {{selected}}/{{total}}', {
                selected: plan.groups.length,
                total: preview.groups.length
              })}
            </TabsTrigger>
          </TabsList>
          <TabsContent value="bots" className="flex-none">
            <div className="scrollbar-sleek h-56 overflow-y-auto rounded-md border border-border p-1">
              {preview.bots.map(({ sourceId: id, name, agent, launch }) => {
                const selected = !excludedBots.has(id)
                const summary = summaries.get(id)
                const purpose = purposes.get(id) ?? ''
                return (
                  <div key={id} className="grid gap-1.5 rounded-md p-2 hover:bg-accent/50">
                    <Label variant="dialog" className="min-w-0 cursor-pointer">
                      <Checkbox
                        checked={selected}
                        disabled={locked}
                        onCheckedChange={() => setExcludedBots(toggle(excludedBots, id))}
                      />
                      <span className="min-w-0 flex-1 break-words">{name}</span>
                      <span className="max-w-1/2 truncate text-xs text-muted-foreground">
                        {[botAgentLabel(agent), launch?.model].filter(Boolean).join(' · ')}
                      </span>
                    </Label>
                    {selected && (
                      <div className="flex min-w-0 items-center gap-2 pl-6">
                        <Input
                          density="compact"
                          disabled={locked}
                          value={purpose}
                          maxLength={BOT_PURPOSE_MAX_LENGTH}
                          aria-label={t('bots.reuseTeam.purposeFor', 'Purpose for {{name}}', {
                            name
                          })}
                          placeholder={t('bots.reuseTeam.purpose', 'Optional purpose for this bot')}
                          onChange={(event) =>
                            setPurposes(new Map(purposes).set(id, event.target.value))
                          }
                        />
                        {summary && !purpose && (
                          <Button
                            type="button"
                            size="xs"
                            variant="ghost-inset"
                            disabled={locked}
                            onClick={() => setPurposes(new Map(purposes).set(id, summary))}
                          >
                            {t('bots.reuseTeam.summary', 'Use summary')}
                          </Button>
                        )}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          </TabsContent>
          <TabsContent value="groups" className="flex-none">
            <div className="scrollbar-sleek h-56 overflow-y-auto rounded-md border border-border p-1">
              <p className="px-2 py-1.5 text-xs text-muted-foreground">
                {t(
                  'bots.reuseTeam.members',
                  'Only groups with all members in the source project appear here. Select all members to include a group.'
                )}
              </p>
              {preview.groups.map(({ sourceId: id, name, botIds }) => (
                <div key={id} className="rounded-md p-2 hover:bg-accent/50">
                  <Label variant="dialog" className="cursor-pointer">
                    <Checkbox
                      checked={selectedGroups.has(id)}
                      disabled={locked || botIds.some((botId) => excludedBots.has(botId))}
                      onCheckedChange={() => setExcludedGroups(toggle(excludedGroups, id))}
                    />
                    <span className="min-w-0 break-words">
                      {name}
                      <span className="block text-xs text-muted-foreground">
                        {botIds.map((botId) => memberNames.get(botId)).join(' · ')}
                      </span>
                    </span>
                  </Label>
                </div>
              ))}
            </div>
          </TabsContent>
        </Tabs>
        {validation && <DialogError>{validation}</DialogError>}
        {error && (
          <DialogError>
            {error} {t('bots.reuseTeam.keep', 'Retry to continue. Closing keeps completed items.')}
          </DialogError>
        )}
        <DialogFooter
          start={
            progress && (
              <span role="status" className="text-xs text-muted-foreground">
                {t('bots.reuseTeam.progress', '{{completed}} of {{total}} created', progress)}
              </span>
            )
          }
        >
          <DialogCancel variant="ghost">
            {error ? t('bots.reuseTeam.close', 'Close') : undefined}
          </DialogCancel>
          <Button
            type="button"
            size="sm"
            disabled={saving || (!error && (!!validation || !!plan.problems.length))}
            onClick={() => void create()}
          >
            {pending && <LoadingSpinner className="size-3.5" />}
            {error
              ? t('bots.reuseTeam.retry', 'Try again')
              : t('bots.reuseTeam.create', 'Create team')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
