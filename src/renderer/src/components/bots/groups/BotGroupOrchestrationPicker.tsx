import { useState } from 'react'
import { ChevronDown, ListOrdered, Radio, Sparkles, Workflow } from 'lucide-react'
import { toast } from 'sonner'
import type { Bot } from '#shared/bot-types'
import {
  resolveBotGroupOrchestration,
  type BotGroup,
  type BotGroupOrchestrationConfig,
  type BotGroupOrchestrationMode
} from '#shared/bots/groups/bot-group'
import { useNativeChatPickerFocusReturn } from '@/components/native-chat/composer/focus/native-chat-picker-focus-return'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate } from '@/i18n/use-translate'
import { callBotGroupRpc } from '@/lib/bot-group-rpc'
import { BotAvatar } from '../avatars/BotAvatar'
import { botErrorText } from '../core/bot-presentation'

const AUTO_COORDINATOR_VALUE = '__auto__'

function orchestrationEquals(
  left: BotGroupOrchestrationConfig | undefined,
  right: BotGroupOrchestrationConfig
): boolean {
  const a = resolveBotGroupOrchestration(left)
  const b = resolveBotGroupOrchestration(right)
  return (
    a.mode === b.mode &&
    (a.coordinatorBotId ?? null) === (b.coordinatorBotId ?? null) &&
    a.synthesize === b.synthesize &&
    a.onTaskFailure === b.onTaskFailure
  )
}

function OrchestrationModeMenuItems({
  mode,
  onSelectMode
}: {
  mode: BotGroupOrchestrationMode
  onSelectMode: (mode: BotGroupOrchestrationMode) => (event: Event) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      <DropdownMenuLabel>
        {t('bots.groups.orchestration.heading', 'Multi-bot orchestration')}
      </DropdownMenuLabel>
      <DropdownMenuRadioGroup value={mode}>
        <DropdownMenuRadioItem
          value="coordinator"
          indicator="check"
          onSelect={onSelectMode('coordinator')}
        >
          <Workflow className="size-5 shrink-0 p-0.5 text-muted-foreground" />
          <div className="min-w-0">
            <div className="truncate">
              {t('bots.groups.orchestration.coordinatorOption', 'Coordinator (DAG)')}
            </div>
            <div className="truncate text-2xs text-muted-foreground">
              {t('bots.groups.orchestration.coordinatorHint', 'Plans parallel and serial stages')}
            </div>
          </div>
        </DropdownMenuRadioItem>
        <DropdownMenuRadioItem
          value="sequential"
          indicator="check"
          onSelect={onSelectMode('sequential')}
        >
          <ListOrdered className="size-5 shrink-0 p-0.5 text-muted-foreground" />
          <div className="min-w-0">
            <div className="truncate">
              {t('bots.groups.orchestration.sequentialOption', 'Sequential relay')}
            </div>
            <div className="truncate text-2xs text-muted-foreground">
              {t('bots.groups.orchestration.sequentialHint', 'Bots reply one by one in order')}
            </div>
          </div>
        </DropdownMenuRadioItem>
        <DropdownMenuRadioItem
          value="broadcast"
          indicator="check"
          onSelect={onSelectMode('broadcast')}
        >
          <Radio className="size-5 shrink-0 p-0.5 text-muted-foreground" />
          <div className="min-w-0">
            <div className="truncate">
              {t('bots.groups.orchestration.broadcastOption', 'Broadcast (parallel)')}
            </div>
            <div className="truncate text-2xs text-muted-foreground">
              {t('bots.groups.orchestration.broadcastHint', 'All bots answer at once')}
            </div>
          </div>
        </DropdownMenuRadioItem>
      </DropdownMenuRadioGroup>
    </>
  )
}

function CoordinatorBotMenuSection({
  bots,
  coordinatorBotId,
  onSelectCoordinator
}: {
  bots: readonly Bot[]
  coordinatorBotId: string | undefined
  onSelectCoordinator: (botId: string | undefined) => (event: Event) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  if (bots.length === 0) {
    return null
  }
  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuLabel>
        {t('bots.groups.orchestration.coordinatorBot', 'Coordinator bot')}
      </DropdownMenuLabel>
      <DropdownMenuRadioGroup value={coordinatorBotId ?? AUTO_COORDINATOR_VALUE}>
        <DropdownMenuRadioItem
          value={AUTO_COORDINATOR_VALUE}
          indicator="check"
          onSelect={onSelectCoordinator(undefined)}
        >
          <Sparkles className="size-5 shrink-0 p-0.5 text-muted-foreground" />
          <span className="truncate">
            {t('bots.groups.orchestration.coordinatorAuto', 'Auto (first member)')}
          </span>
        </DropdownMenuRadioItem>
        {bots.map((bot) => (
          <DropdownMenuRadioItem
            key={bot.id}
            value={bot.id}
            textValue={bot.name}
            indicator="check"
            onSelect={onSelectCoordinator(bot.id)}
          >
            <BotAvatar bot={bot} className="size-5" />
            <span className="truncate" title={bot.name}>
              {bot.name}
            </span>
          </DropdownMenuRadioItem>
        ))}
      </DropdownMenuRadioGroup>
    </>
  )
}

function OrchestrationOptionsMenuSection({
  mode,
  synthesize,
  onTaskFailure,
  onToggleSynthesize,
  onToggleStopOnFailure
}: {
  mode: BotGroupOrchestrationMode
  synthesize: boolean
  onTaskFailure: 'continue' | 'stop'
  onToggleSynthesize: (checked: boolean) => void
  onToggleStopOnFailure: (checked: boolean) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  if (mode === 'broadcast') {
    return null
  }
  return (
    <>
      <DropdownMenuSeparator />
      {mode === 'coordinator' ? (
        <DropdownMenuCheckboxItem
          checked={synthesize}
          onSelect={(event) => event.preventDefault()}
          onCheckedChange={(checked) => onToggleSynthesize(checked === true)}
        >
          {t('bots.groups.orchestration.synthesize', 'Final synthesis by coordinator')}
        </DropdownMenuCheckboxItem>
      ) : null}
      <DropdownMenuCheckboxItem
        checked={onTaskFailure === 'stop'}
        onSelect={(event) => event.preventDefault()}
        onCheckedChange={(checked) => onToggleStopOnFailure(checked === true)}
      >
        {t('bots.groups.orchestration.stopOnFailure', 'Stop remaining stages on failure')}
      </DropdownMenuCheckboxItem>
    </>
  )
}

export function BotGroupOrchestrationPicker({
  group,
  bots,
  onChange,
  focusComposer
}: {
  group: BotGroup
  bots: readonly Bot[]
  onChange: (group: BotGroup) => void
  focusComposer?: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const { triggerRef, notePick, onInteractOutside, onCloseAutoFocus } =
    useNativeChatPickerFocusReturn(focusComposer)

  if (bots.length < 2 && group.orchestration === undefined) {
    return null
  }

  const current = resolveBotGroupOrchestration(group.orchestration)
  const coordinatorBot = current.coordinatorBotId
    ? bots.find((bot) => bot.id === current.coordinatorBotId)
    : undefined

  const modeLabel =
    current.mode === 'coordinator'
      ? coordinatorBot
        ? t('bots.groups.orchestration.coordinatorNamed', 'Coordinator · {{name}}', {
            name: coordinatorBot.name
          })
        : t('bots.groups.orchestration.coordinator', 'Coordinator')
      : current.mode === 'sequential'
        ? t('bots.groups.orchestration.sequential', 'Sequential')
        : t('bots.groups.orchestration.broadcast', 'Broadcast')

  const saveConfig = async (
    next: BotGroupOrchestrationConfig,
    closeAfter = true
  ): Promise<void> => {
    if (saving) {
      return
    }
    notePick()
    if (orchestrationEquals(group.orchestration, next)) {
      if (closeAfter) {
        setOpen(false)
      }
      return
    }
    setSaving(true)
    try {
      const result = await callBotGroupRpc(group, 'bots.groups.update', {
        groupId: group.id,
        revision: group.revision,
        orchestration: next
      })
      onChange(result.group)
    } catch (error) {
      toast.error(botErrorText(error))
    }
    setSaving(false)
    if (closeAfter) {
      setOpen(false)
    }
  }

  const selectMode = (mode: BotGroupOrchestrationMode) => (event: Event) => {
    event.preventDefault()
    void saveConfig({
      mode,
      ...(mode === 'coordinator' && current.coordinatorBotId
        ? { coordinatorBotId: current.coordinatorBotId }
        : {}),
      synthesize: current.synthesize,
      onTaskFailure: current.onTaskFailure
    })
  }

  const selectCoordinator = (botId: string | undefined) => (event: Event) => {
    event.preventDefault()
    void saveConfig({
      mode: 'coordinator',
      ...(botId ? { coordinatorBotId: botId } : {}),
      synthesize: current.synthesize,
      onTaskFailure: current.onTaskFailure
    })
  }

  const toggleSynthesize = (checked: boolean) => {
    void saveConfig(
      {
        mode: current.mode,
        ...(current.coordinatorBotId ? { coordinatorBotId: current.coordinatorBotId } : {}),
        synthesize: checked,
        onTaskFailure: current.onTaskFailure
      },
      false
    )
  }

  const toggleStopOnFailure = (checked: boolean) => {
    void saveConfig(
      {
        mode: current.mode,
        ...(current.coordinatorBotId ? { coordinatorBotId: current.coordinatorBotId } : {}),
        synthesize: current.synthesize,
        onTaskFailure: checked ? 'stop' : 'continue'
      },
      false
    )
  }

  return (
    <DropdownMenu open={open} onOpenChange={(next) => setOpen(next && !saving)}>
      <DropdownMenuTrigger asChild>
        <Button
          ref={triggerRef}
          variant="chat-ghost"
          size="xs"
          aria-disabled={saving}
          aria-busy={saving}
          aria-label={t(
            'bots.groups.orchestration.triggerAria',
            'Multi-bot orchestration: {{mode}}',
            {
              mode: modeLabel
            }
          )}
          className="max-w-52"
        >
          <Workflow className="size-3 shrink-0 text-chat-foreground-faint" />
          <span className="truncate text-chat-foreground" title={modeLabel}>
            {modeLabel}
          </span>
          {saving ? (
            <span className="inline-flex shrink-0 transition-opacity delay-200 duration-0 starting:opacity-0">
              <LoadingSpinner className="size-3" />
            </span>
          ) : (
            <ChevronDown className="size-3 shrink-0" />
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        side="top"
        collisionPadding={8}
        className="w-68 max-w-[calc(100vw-1rem)]"
        onInteractOutside={onInteractOutside}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <OrchestrationModeMenuItems mode={current.mode} onSelectMode={selectMode} />
        {current.mode === 'coordinator' ? (
          <CoordinatorBotMenuSection
            bots={bots}
            coordinatorBotId={current.coordinatorBotId}
            onSelectCoordinator={selectCoordinator}
          />
        ) : null}
        <OrchestrationOptionsMenuSection
          mode={current.mode}
          synthesize={current.synthesize}
          onTaskFailure={current.onTaskFailure}
          onToggleSynthesize={toggleSynthesize}
          onToggleStopOnFailure={toggleStopOnFailure}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
