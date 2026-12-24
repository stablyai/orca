import { useEffect, useId, useState } from 'react'
import { botHostTarget } from '@/lib/bot-hosts'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import type { AgentSessionOptionsResult } from '../../../../../shared/agent-session/options/protocol/agent-session-options-result'
import { Label } from '@/components/ui/label'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { SettingsInsetGroup } from '@/components/bots/settings-view/BotSettingsRows'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import type { Bot } from '../../../../../shared/bot-types'
import {
  CodexHomeContextSchema,
  type CodexHomeContext
} from '../../../../../shared/bots/bot-codex-home-context'

export function BotCodexHomeContext({
  bot,
  save
}: {
  bot: Bot
  save: (value: CodexHomeContext | null) => Promise<Bot | null>
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const { hostId, chatSessionId } = bot
  const [reported, setReported] = useState<number>()
  useEffect(() => {
    if (!chatSessionId) {
      return
    }
    let current = true
    void callStructuredAgentSession<AgentSessionOptionsResult>(
      botHostTarget(hostId),
      'agentSession.options',
      { sessionId: chatSessionId }
    )
      .then((answer) => {
        const used = answer.contextUsage?.current.used
        if (current && used?.kind === 'report') {
          setReported(used.windowTokens)
        }
      })
      .catch(() => undefined)
    return () => {
      current = false
    }
  }, [hostId, chatSessionId])
  const model = bot.launch?.model
  const saved = bot.codexHomeContext
  const current = saved?.model === model ? saved : undefined
  const [draft, setDraft] = useState<{ windowText: string; compactText: string }>()
  const windowText = draft?.windowText ?? String(current?.window ?? '')
  const compactText = draft?.compactText ?? String(current?.compact ?? '')
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState<'save' | 'reset'>()
  const parsed = CodexHomeContextSchema.safeParse({
    model,
    window: /^\d+$/.test(windowText) ? Number(windowText) : undefined,
    ...(compactText ? { compact: /^\d+$/.test(compactText) ? Number(compactText) : null } : {})
  })
  const dirty =
    failed === 'save' ||
    windowText !== String(current?.window ?? '') ||
    compactText !== String(current?.compact ?? '')
  const invalid = dirty && !parsed.success
  const windowId = useId()
  const compactId = useId()
  const errorId = useId()
  const invalidField = (field: 'window' | 'compact') => {
    const error = invalid && parsed.error.issues.some((issue) => issue.path[0] === field)
    return { 'aria-invalid': error, 'aria-describedby': error ? errorId : undefined }
  }
  const submit = async (value: CodexHomeContext | null) => {
    setDraft({ windowText, compactText })
    setSaving(true)
    setFailed(undefined)
    const action = value ? 'save' : 'reset'
    try {
      const result = await save(value)
      if (!result || JSON.stringify(result.codexHomeContext ?? null) !== JSON.stringify(value)) {
        setFailed(action)
      } else {
        setDraft(undefined)
      }
    } catch {
      setFailed(action)
    }
    setSaving(false)
  }
  return (
    <SettingsInsetGroup
      title={t('settings.bots.codexHomeTitle', 'Codex Home Chat')}
      className="mt-4"
    >
      <div className="space-y-3 px-3 py-2.5 text-settings-detail">
        <p className="leading-4 text-muted-foreground">
          {model
            ? t(
                'settings.bots.codexHomeScope',
                'Only your Home Chat on {{model}}. Changes apply on the next message when idle.',
                { model }
              )
            : t(
                'settings.bots.codexHomePick',
                'Choose a specific Codex model above to set token limits.'
              )}
        </p>
        {saved && !current && (
          <p>
            {t('settings.bots.codexHomeInactive', 'Saved limits for {{model}} are inactive.', {
              model: saved.model
            })}
          </p>
        )}
        {model && (
          <>
            <div className="space-y-1">
              <Label variant="control" htmlFor={windowId}>
                {t('settings.bots.codexHomeWindow', 'Context window (tokens)')}
              </Label>
              <Input
                id={windowId}
                density="compact"
                inputMode="numeric"
                value={windowText}
                disabled={saving}
                {...invalidField('window')}
                placeholder={t('settings.bots.codexHomeDefault', 'Codex default')}
                onChange={(event) => setDraft({ windowText: event.target.value, compactText })}
              />
            </div>
            <div className="space-y-1">
              <Label variant="control" htmlFor={compactId}>
                {t('settings.bots.codexHomeCompact', 'Auto-compact at (optional)')}
              </Label>
              <Input
                id={compactId}
                density="compact"
                inputMode="numeric"
                value={compactText}
                disabled={saving}
                {...invalidField('compact')}
                placeholder={t('settings.bots.codexHomeDefault', 'Codex default')}
                onChange={(event) => setDraft({ windowText, compactText: event.target.value })}
              />
            </div>
            {invalid && (
              <p id={errorId} role="alert" className="text-destructive">
                {t(
                  'settings.bots.codexHomeInvalid',
                  'Enter 32,768–2,000,000 tokens. The optional threshold must be at least 16,384 and below the window.'
                )}
              </p>
            )}
            <p className="leading-4 text-muted-foreground">
              {t(
                'settings.bots.codexHomeHelp',
                'Codex can reserve tokens, cap the window or compact earlier. Unsupported setups keep their defaults. Check the context meter after a reply for the reported capacity.'
              )}
            </p>
          </>
        )}
        {reported !== undefined && (
          <p>
            {t(
              'settings.bots.codexHomeReported',
              'Last reported window on open: {{tokens}} tokens. This may reflect an earlier model or setting.',
              { tokens: reported.toLocaleString(intlLocale) }
            )}
          </p>
        )}
        {failed && (
          <p role="alert" className="text-destructive">
            {t(
              'settings.bots.codexHomeFailed',
              'Could not save limits. Check the host and try again.'
            )}
          </p>
        )}
        {(saved || model || saving || failed) && (
          <div className="flex flex-wrap justify-end gap-2">
            {(saved || saving || failed === 'reset') && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={saving}
                onClick={() => void submit(null)}
              >
                {t('settings.bots.codexHomeReset', 'Restore defaults')}
              </Button>
            )}
            {model && (
              <Button
                type="button"
                size="sm"
                disabled={saving || !dirty || !parsed.success}
                onClick={() => {
                  if (parsed.success) {
                    void submit(parsed.data)
                  }
                }}
              >
                {t('settings.bots.codexHomeSave', 'Save limits')}
              </Button>
            )}
          </div>
        )}
      </div>
    </SettingsInsetGroup>
  )
}
