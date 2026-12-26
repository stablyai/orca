// Owner-only per-(Bot × Group) main-chat regex triggers section inside BotLarkCard.
import React, { useRef, useState } from 'react'
import { Pencil, Plus, RefreshCw, Trash2, TriangleAlert, Users } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Switch } from '@/components/ui/switch'
import { useTranslate } from '@/i18n/use-translate'
import { refreshBotHost, updateBot } from '@/lib/bot-catalog'
import { useBotConnectorPaged } from '@/lib/bots/settings/bot-connector-page'
import { cn } from '@/lib/class-names'
import { larkMembersOf, type Bot, type BotLarkApp } from '#shared/bot-types'
import type { ConnectorLarkAppStatus } from '#shared/connector-bot-lark-contract'
import { errorMessage } from '#shared/errors/error-message'
import {
  LARK_GROUP_REGEX_MAX_RULES,
  larkGroupRegexRulesForApp,
  type LarkGroupRegexTriggerRule,
  type LarkGroupRegexTriggerUpdate
} from '#shared/lark/lark-group-regex-rules'
import { BotConnectorCaption } from '../connectors/bot-connector-people'
import { SettingsInsetGroup } from '../settings-view/BotSettingsRows'
import {
  describeLarkGroupRegexError,
  extractLarkGroupRegexErrorCode,
  isStaleLarkGroupRegexErrorCode
} from './lark-group-regex-copy'
import {
  beginRegexRuleSave,
  buildRegexRuleClearUpdate,
  buildRegexRuleSavePayload,
  buildRegexRuleTogglePayload,
  clearRegexEditorError,
  closeRegexEditor,
  finishRegexRuleSave,
  INITIAL_REGEX_EDITOR_STATE,
  isRegexEditorLocked,
  markRegexEditorTouched,
  openRegexEditor,
  updateRegexEditorDraft
} from './lark-group-regex-editor-state'
import { useLarkRegexEscapeGuard } from './lark-group-regex-escape-guard'
import { LarkGroupRegexGroupPicker } from './LarkGroupRegexGroupPicker'
import { LarkGroupRegexRuleEditor, type LarkGroupRegexEditTarget } from './LarkGroupRegexRuleEditor'
import { LarkGroupRegexStatusNotice } from './LarkGroupRegexStatusNotice'

const ROW = 'flex min-h-11 w-full min-w-0 items-center gap-2.5 px-3 py-2 text-[13px]'

async function saveLarkGroupRegexTrigger(
  bot: Bot,
  update: LarkGroupRegexTriggerUpdate
): Promise<{ ok: true } | { ok: false; error: unknown }> {
  try {
    await updateBot(bot, { setLarkGroupRegexTrigger: update })
    return { ok: true }
  } catch (error: unknown) {
    return { ok: false, error }
  }
}

export function LarkGroupRegexTriggersSection(props: {
  bot: Bot
  app: BotLarkApp
  service: string
  live: ConnectorLarkAppStatus | null
  checkingApproval: boolean
  onCheckApproval: () => void
  formatError?: (error: unknown) => string
}): React.JSX.Element | null {
  const { bot, app, service, live, checkingApproval, onCheckApproval, formatError } = props
  const t = useTranslate()
  const paged = useBotConnectorPaged()
  const [pickerOpen, setPickerOpen] = useState(false)
  const [editorState, setEditorState] = useState(INITIAL_REGEX_EDITOR_STATE)
  const sectionRef = useRef<HTMLDivElement>(null)
  const inFlightSaveRef = useRef(0)
  const nextSaveIdRef = useRef(0)
  const anyBusy = isRegexEditorLocked(editorState)

  useLarkRegexEscapeGuard(sectionRef, !bot.shareViewer && anyBusy && editorState.editing === null)

  // Only the bot owner manages local Feishu/Lark regex trigger rules.
  if (bot.shareViewer) {
    return null
  }

  const { editing, busyChatId, errorText, staleConflict } = editorState
  const rules = larkGroupRegexRulesForApp(bot, app.appId)
  const configuredChatIds = new Set(rules.map((rule) => rule.chatId))
  const totalRules = bot.larkGroupRegexTriggers?.length ?? 0
  const capped = totalRules >= LARK_GROUP_REGEX_MAX_RULES
  const hasEnabledRules = rules.some((rule) => rule.enabled)

  const memberGroupNames = new Map(
    larkMembersOf(bot.members, app.appId)
      .filter((member) => member.kind === 'group' && member.name)
      .map((member) => [member.id, member.name] as const)
  )

  const ruleDisplayName = (rule: LarkGroupRegexTriggerRule): string =>
    rule.chatName || memberGroupNames.get(rule.chatId) || rule.chatId

  const formatSaveError = (error: unknown): string => {
    const code = extractLarkGroupRegexErrorCode(error)
    return code ? describeLarkGroupRegexError(code, t) : (formatError ?? errorMessage)(error)
  }

  const persistUpdate = async (
    update: LarkGroupRegexTriggerUpdate,
    closeTarget?: { sessionId: number; submittedDraft: string }
  ): Promise<void> => {
    if (inFlightSaveRef.current !== 0) {
      return
    }
    const saveId = ++nextSaveIdRef.current
    inFlightSaveRef.current = saveId
    setEditorState((current) => beginRegexRuleSave(current, update.chatId, saveId).state)
    const result = await saveLarkGroupRegexTrigger(bot, update)
    if (inFlightSaveRef.current === saveId) {
      inFlightSaveRef.current = 0
    }
    if (result.ok) {
      setEditorState((current) => finishRegexRuleSave(current, saveId, { ok: true, closeTarget }))
      return
    }
    const stale = isStaleLarkGroupRegexErrorCode(extractLarkGroupRegexErrorCode(result.error))
    if (stale) {
      void refreshBotHost(bot.hostId)
    }
    setEditorState((current) =>
      finishRegexRuleSave(current, saveId, {
        ok: false,
        errorText: formatSaveError(result.error),
        staleConflict: stale
      })
    )
  }

  const openEditorForGroup = (group: { chatId: string; chatName?: string }): void => {
    if (inFlightSaveRef.current !== 0 || isRegexEditorLocked(editorState)) {
      return
    }
    setPickerOpen(false)
    const existing = rules.find((rule) => rule.chatId === group.chatId)
    setEditorState((current) =>
      openRegexEditor(current, group, existing, memberGroupNames.get(group.chatId))
    )
  }

  const updateEditingDraft = (sessionId: number, draft: string): void => {
    setEditorState((current) => updateRegexEditorDraft(current, sessionId, draft))
  }

  const markEditingTouched = (sessionId: number): void => {
    setEditorState((current) => markRegexEditorTouched(current, sessionId))
  }

  const saveEditingTarget = (target: LarkGroupRegexEditTarget, pattern: string): void => {
    void persistUpdate(
      {
        appId: app.appId,
        chatId: target.chatId,
        ...(target.chatName ? { chatName: target.chatName } : {}),
        rule: buildRegexRuleSavePayload(target, pattern)
      },
      { sessionId: target.sessionId, submittedDraft: target.draft }
    )
  }

  const refreshRules = (): void => {
    void refreshBotHost(bot.hostId)
  }

  const isEditingExisting =
    editing !== null && !editing.isNew && configuredChatIds.has(editing.chatId)
  const showStatusNotice = rules.length > 0 || editing !== null

  return (
    <div ref={sectionRef} className={paged ? 'mt-3.5' : 'mt-3'}>
      <BotConnectorCaption
        title={t('bots.lark.regexTriggers.caption', 'Group regex triggers')}
        count={rules.length > 0 ? rules.length : undefined}
      />
      <SettingsInsetGroup className={paged ? '*:border *:border-border *:bg-card' : undefined}>
        {rules.map((rule) => {
          if (editing && !editing.isNew && editing.chatId === rule.chatId) {
            const active = editing
            return (
              <LarkGroupRegexRuleEditor
                key={`editor:${active.sessionId}`}
                target={active}
                saving={anyBusy}
                saveError={errorText}
                onRefresh={staleConflict ? refreshRules : undefined}
                onDraftChange={(draft) => updateEditingDraft(active.sessionId, draft)}
                onTouch={() => markEditingTouched(active.sessionId)}
                onClearSaveError={() => setEditorState(clearRegexEditorError)}
                onCancel={() => setEditorState(closeRegexEditor)}
                onSave={(pattern) => saveEditingTarget(active, pattern)}
              />
            )
          }
          const busy = busyChatId === rule.chatId
          const name = ruleDisplayName(rule)
          return (
            <div key={rule.chatId} data-inset-row="" className={cn(ROW, 'group/regex')}>
              <span
                aria-hidden
                className="flex size-5.5 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground"
              >
                <Users className="size-3" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-1.5">
                  <span className="truncate font-medium text-foreground">{name}</span>
                  {!rule.enabled ? (
                    <span className="shrink-0 text-2xs text-muted-foreground">
                      {t('bots.lark.regexTriggers.off', 'Off')}
                    </span>
                  ) : null}
                </span>
                <code
                  title={rule.pattern}
                  className="block truncate font-mono text-xs text-muted-foreground"
                >
                  {rule.pattern}
                </code>
              </span>
              <span className="flex shrink-0 items-center gap-1">
                <Switch
                  size="compact"
                  checked={rule.enabled}
                  disabled={anyBusy}
                  pending={busy ? 'saving' : undefined}
                  aria-label={t(
                    'bots.lark.regexTriggers.toggleRule',
                    'Toggle regex trigger for {{name}}',
                    {
                      name
                    }
                  )}
                  onCheckedChange={(checked) => {
                    void persistUpdate({
                      appId: app.appId,
                      chatId: rule.chatId,
                      ...(rule.chatName ? { chatName: rule.chatName } : {}),
                      rule: buildRegexRuleTogglePayload(rule, checked)
                    })
                  }}
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  disabled={anyBusy}
                  aria-label={t(
                    'bots.lark.regexTriggers.editRule',
                    'Edit regex trigger for {{name}}',
                    {
                      name
                    }
                  )}
                  onClick={() => openEditorForGroup({ chatId: rule.chatId, chatName: name })}
                >
                  <Pencil className="size-3" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  disabled={anyBusy}
                  aria-label={t(
                    'bots.lark.regexTriggers.clearRule',
                    'Clear regex trigger for {{name}}',
                    {
                      name
                    }
                  )}
                  onClick={() => {
                    void persistUpdate(buildRegexRuleClearUpdate(app.appId, rule))
                  }}
                >
                  <Trash2 className="size-3" />
                </Button>
              </span>
            </div>
          )
        })}

        {editing && !isEditingExisting ? (
          <LarkGroupRegexRuleEditor
            key={`editor:${editing.sessionId}`}
            target={editing}
            saving={anyBusy}
            saveError={errorText}
            onRefresh={staleConflict ? refreshRules : undefined}
            onDraftChange={(draft) => updateEditingDraft(editing.sessionId, draft)}
            onTouch={() => markEditingTouched(editing.sessionId)}
            onClearSaveError={() => setEditorState(clearRegexEditorError)}
            onCancel={() => setEditorState(closeRegexEditor)}
            onSave={(pattern) => saveEditingTarget(editing, pattern)}
          />
        ) : null}

        <Popover open={pickerOpen} onOpenChange={setPickerOpen}>
          <PopoverTrigger asChild>
            <button
              type="button"
              data-inset-row=""
              disabled={capped || anyBusy}
              title={
                capped
                  ? t(
                      'bots.lark.regexTriggers.error.rulesLimit',
                      'At most {{max}} group regex triggers can be configured for one bot.',
                      { max: LARK_GROUP_REGEX_MAX_RULES }
                    )
                  : undefined
              }
              className={cn(
                ROW,
                'text-left text-muted-foreground outline-none transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:bg-accent/60 disabled:pointer-events-none disabled:opacity-50'
              )}
            >
              <span className="flex size-5.5 shrink-0 items-center justify-center rounded-full border border-dashed border-muted-foreground/50">
                <Plus className="size-3" />
              </span>
              <span className="min-w-0 flex-1 truncate font-medium">
                {t('bots.lark.regexTriggers.addGroup', 'Add group trigger')}
              </span>
            </button>
          </PopoverTrigger>
          <PopoverContent
            align="start"
            collisionPadding={8}
            wheelScroll
            className="flex w-80 max-w-(--radix-popover-content-available-width) flex-col"
          >
            {pickerOpen ? (
              <LarkGroupRegexGroupPicker
                bot={bot}
                app={app}
                service={service}
                configuredChatIds={configuredChatIds}
                onPick={openEditorForGroup}
              />
            ) : null}
          </PopoverContent>
        </Popover>
      </SettingsInsetGroup>

      {errorText && !editing ? (
        <div
          role="alert"
          className="mt-2 flex items-center gap-2 rounded-md border border-destructive/40 px-2.5 py-1.5 text-xs text-destructive"
        >
          <TriangleAlert className="size-3.5 shrink-0" aria-hidden />
          <span className="min-w-0 flex-1">{errorText}</span>
          {staleConflict ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={anyBusy}
              onClick={refreshRules}
            >
              <RefreshCw className="size-3" />
              {t('bots.lark.regexTriggers.refresh', 'Refresh')}
            </Button>
          ) : null}
        </div>
      ) : null}

      {showStatusNotice ? (
        <LarkGroupRegexStatusNotice
          app={app}
          service={service}
          live={live}
          hasEnabledRules={hasEnabledRules}
          checkingApproval={checkingApproval}
          onCheckApproval={onCheckApproval}
        />
      ) : null}

      <p className="mt-2 text-xs leading-5 text-muted-foreground">
        {t(
          'bots.lark.regexTriggers.footNote',
          'Off by default. Matches human messages in normal group main chats (not threads, topic groups, or DMs) while keeping existing Who can ask, Stop, and approval limits. @mentions always still work.'
        )}
      </p>
    </div>
  )
}
