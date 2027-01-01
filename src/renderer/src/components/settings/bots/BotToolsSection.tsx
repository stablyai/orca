import React, { useCallback, useId, useLayoutEffect, useRef, useState } from 'react'
import { ChevronDown, Plus, Puzzle, Trash2, Wrench } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { BotConnectorRowFrame, ConnectorStatus } from '@/components/bots/connectors/BotConnectorRow'
import { RowRecheckStatus } from '@/components/bots/connectors/bot-connector-row-parts'
import { ConnectorPageBrowserPicker } from '@/components/bots/connectors/ConnectorPageBrowserPicker'
import { AddBotToolDialog } from '@/components/bots/tools/AddBotToolDialog'
import { BotToolFinishSignIn } from '@/components/bots/tools/BotToolFinishSignIn'
import { BotToolKeyEntry, useBotToolKeyFix } from '@/components/bots/tools/BotToolKeyEntry'
import { botToolSubtitle, botToolTitle } from '#shared/bots/tools/bot-tool-labels'
import { botToolErrorMessage, removeBotTool } from '@/components/bots/tools/bot-tools-client'
import { useBotToolSignInAction } from '@/components/bots/tools/bot-tool-sign-in-action'
import { useBotToolRecheck, useBotTools } from '@/components/bots/tools/bot-tool-checks'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { botAgentLabel } from '@/components/bots/core/bot-presentation'
import { toolsLine } from '@/components/bots/settings-view/bot-settings-row-states'
import type { Bot } from '#shared/bot-types'
import {
  botToolProblemOwnWords,
  botToolProblemText,
  maySetUpBotTools,
  type BotInheritedTool,
  type BotOwnTool,
  type BotToolProblem,
  type BotTools
} from '#shared/bot-tools'
import { cn } from '@/lib/class-names'
import { BotHostMcpServersRow } from './BotHostMcpServersRow'
import { SettingsSubsectionHeader } from '../form-controls/SettingsFormControls'
import { SettingsGroupScrollRows } from '../section-layout/SettingsGroup'
import { ComposioToolRow } from '@/components/bots/composio/ComposioToolRow'
import { BotToolLogo } from '@/components/bots/apps/BotToolLogo'
import { COMPOSIO_SESSION_MCP_URL } from '#shared/composio/composio-apps'

function OwnToolRow(props: {
  bot: Bot
  tool: BotOwnTool
  problem: BotToolProblem | undefined
  /** The bot's check is under way. */
  checkPending: boolean
  onEdit: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const { bot, tool, problem } = props
  const [busy, setBusy] = useState(false)
  const title = botToolTitle(tool.name)
  const subtitle = botToolSubtitle(tool)
  const signIn = useBotToolSignInAction(bot, tool, problem)
  const keyFix = useBotToolKeyFix(bot, tool, busy)
  const run = (action: () => Promise<void>) => {
    setBusy(true)
    void action()
      .catch((error: unknown) => toast.error(botToolErrorMessage(error)))
      .finally(() => setBusy(false))
  }
  const recheck = useBotToolRecheck(bot, problem, props.checkPending)
  const unchecked = !tool.signIn && !keyFix && problem?.kind === 'unconfirmed' && !problem.detail
  const checking = recheck.busy || unchecked
  // A problem the sign-in doesn't explain: the server won't start, or the check didn't finish.
  const other = !checking && problem && problem.kind !== 'sign-in' && !keyFix ? problem : undefined
  const otherText = botToolProblemText(other, t)
  const editButtonRef = useRef<HTMLButtonElement>(null)
  const detailRef = useRef<HTMLParagraphElement>(null)
  const restoreFocus = useRef(false)
  const hasCheckAgain = Boolean(other) || recheck.busy
  // Ref cleanup runs before React removes the button from the DOM, so activeElement is still accurate even if Chrome fires blur during removal.
  const checkAgainRef = useCallback((node: HTMLButtonElement | null) => {
    if (!node) {
      return
    }
    return () => {
      restoreFocus.current = document.activeElement === node
    }
  }, [])
  useLayoutEffect(() => {
    if (!hasCheckAgain && restoreFocus.current) {
      restoreFocus.current = false
      const active = document.activeElement
      if (!active || active === document.body) {
        const target = editButtonRef.current ?? detailRef.current
        target?.focus({ preventScroll: true })
      }
    }
  }, [hasCheckAgain])
  const otherLabel = !other
    ? null
    : other.kind === 'unconfirmed'
      ? t('settings.bots.tools.details.unconfirmed', 'Not confirmed')
      : t('settings.bots.tools.wontStart', 'Won’t start')
  const recheckStatus = recheck.status(
    t,
    title,
    keyFix?.line ?? otherLabel ?? signIn.line,
    subtitle
  )
  const signInPicker =
    !keyFix && signIn.action?.choices ? (
      <ConnectorPageBrowserPicker
        bot={bot}
        service={title}
        label={signIn.action.label}
        choices={signIn.action.choices}
        onChoose={signIn.action.run}
        size="xs"
        className="relative w-auto"
        disabled={busy || signIn.action.busy}
      />
    ) : null
  return (
    <BotConnectorRowFrame
      icon={null}
      logo={<BotToolLogo name={tool.name} detail={tool.detail} />}
      name={title}
      description={subtitle}
      status={otherLabel ? { label: otherLabel, tone: 'attention' } : null}
      checking={checking}
      notice={
        keyFix ? (
          <ConnectorStatus label={keyFix.line} tone="attention" checking={false} />
        ) : signIn.line && signIn.face !== 'signed-in' ? (
          <ConnectorStatus label={signIn.line} tone="attention" checking={false} />
        ) : null
      }
      fix={
        keyFix
          ? keyFix.fix
          : signIn.action && !signInPicker
            ? {
                label: signIn.action.label,
                disabled: busy || signIn.action.busy,
                onClick: () => signIn.action?.run(),
                opensRow: true
              }
            : null
      }
      trailing={
        <>
          {signInPicker}
          <RowRecheckStatus offered={hasCheckAgain} text={recheckStatus} />
        </>
      }
      defaultOpen={signIn.started}
    >
      <div className="flex items-center gap-2 pt-4">
        <p
          ref={detailRef}
          tabIndex={-1}
          className="min-w-0 flex-1 truncate font-mono text-xs leading-5 text-muted-foreground"
        >
          {tool.detail}
        </p>
        {hasCheckAgain ? (
          <Button
            ref={checkAgainRef}
            variant="ghost"
            size="xs"
            disabled={busy && !recheck.busy}
            aria-disabled={recheck.busy || undefined}
            onClick={() => {
              if (!recheck.busy) {
                recheck.run()
              }
            }}
          >
            {t('settings.bots.tools.details.checkAgain', 'Check again')}
          </Button>
        ) : null}
        {maySetUpBotTools(bot) ? (
          <Button
            ref={editButtonRef}
            variant="ghost"
            size="xs"
            disabled={busy}
            onClick={props.onEdit}
          >
            {t('settings.bots.edit', 'Edit')}
          </Button>
        ) : null}
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={t('settings.bots.tools.remove', 'Remove')}
              disabled={busy}
              onClick={() => run(() => removeBotTool(bot, tool.name))}
            >
              <Trash2 />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="left">{t('settings.bots.tools.remove', 'Remove')}</TooltipContent>
        </Tooltip>
      </div>
      {keyFix?.entering ? (
        <BotToolKeyEntry bot={bot} name={tool.name} onClose={keyFix.close} />
      ) : null}
      {signIn.pasteBack ? <BotToolFinishSignIn bot={bot} name={tool.name} openAgain /> : null}
      {otherText ? (
        <p
          className={cn(
            'mt-2 text-xs leading-5 text-muted-foreground',
            !botToolProblemOwnWords(other) && other?.kind !== 'unconfirmed' && 'font-mono'
          )}
        >
          {otherText}
        </p>
      ) : null}
    </BotConnectorRowFrame>
  )
}

/** The owner's own tools, folded into one read-only row. */
function InheritedToolsRow(props: {
  agent: Bot['agent']
  tools: readonly BotInheritedTool[]
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const panelId = useId()
  const agent = botAgentLabel(props.agent)
  const count = props.tools.length
  return (
    <div data-state={open ? 'open' : 'closed'} className="group">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((value) => !value)}
        className="flex w-full items-center gap-3 px-4 py-3 text-left transition-colors outline-none hover:bg-accent/40 focus-visible:bg-accent/40"
      >
        <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted">
          <Wrench className="size-4 text-muted-foreground" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium">
            {open
              ? t('settings.bots.tools.fromYoursOpen', '{{count}} from your {{agent}}', {
                  count,
                  agent
                })
              : t('settings.bots.tools.fromYours', '{{count}} more from your {{agent}}', {
                  count,
                  agent
                })}
          </span>
          <span className="block truncate text-xs text-muted-foreground">
            {open
              ? t('settings.bots.tools.readOnly', 'Read-only here. Change them in {{agent}}.', {
                  agent
                })
              : props.tools.map((tool) => botToolTitle(tool.name)).join(', ')}
          </span>
        </span>
        <ChevronDown
          className="size-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-180"
          aria-hidden
        />
      </button>
      <div id={panelId} hidden={!open} className="pr-4 pb-3 pl-15">
        <ul className="flex flex-col gap-0.5">
          {props.tools.map((tool) => (
            <li
              key={`${tool.plugin ? 'plugin' : 'server'}:${tool.name}`}
              className="flex min-h-7 items-center gap-2 py-0.5 text-sm"
            >
              {tool.plugin ? (
                <span className="flex size-5 shrink-0 items-center justify-center rounded bg-muted">
                  <Puzzle className="size-3 text-muted-foreground" />
                </span>
              ) : (
                <BotToolLogo name={tool.name} size="sm" />
              )}
              {/* The badge drops below only when the name would get under 88px and less than its own width. */}
              <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5">
                <span className="min-w-0 grow basis-[calc-size(max-content,min(size,5.5rem))] wrap-anywhere">
                  {botToolTitle(tool.name)}
                </span>
                {tool.plugin ? (
                  <Badge variant="compactMuted">{t('settings.bots.tools.plugin', 'Plugin')}</Badge>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}

function AddToolRow({ onOpen }: { onOpen: () => void }): React.JSX.Element {
  const t = useTranslate()
  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex w-full items-center gap-3 px-4 py-3 text-left transition-colors outline-none hover:bg-accent/40 focus-visible:bg-accent/40"
    >
      <span className="flex size-8 shrink-0 items-center justify-center rounded-md border border-dashed border-muted-foreground/50 text-muted-foreground">
        <Plus className="size-4" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium">
          {t('settings.bots.tools.add', 'Add a tool')}
        </span>
      </span>
    </button>
  )
}

/** The Tools line with the host's servers first: "Your MCP servers, Sentry · 3 more from Claude Code". */
function hostMcpLine(t: Translate, line: string | null, tools: BotTools): string {
  return line && (tools.own.length > 0 || tools.inherited.length > 0)
    ? t('settings.bots.tools.hostMcpAndMore', 'Your MCP servers, {{rest}}', { rest: line })
    : t('settings.bots.tools.hostMcp', 'Your MCP servers')
}

/** Settings › Bots › this bot › Tools: its own tools, then the ones it gets from its owner's agent. */
export function BotToolsSection({ bot }: { bot: Bot }): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const { view, refreshing } = useBotTools(bot)
  // Held here, not in the tool's row: a rename or removal elsewhere drops the row mid-edit.
  const [editor, setEditor] = useState<{ name?: string; open: boolean }>({ open: false })
  const tools = view.status === 'ready' ? view.tools : null
  const hostMcpServers = maySetUpBotTools(bot) ? tools?.hostMcpServers : undefined
  // The Composio row is this tool, drawn as its app catalog.
  const ownTools = tools?.own.filter((tool) => !COMPOSIO_SESSION_MCP_URL.test(tool.detail)) ?? []
  const title = t('settings.bots.tools.title', 'Tools')
  // Composio's row counts though it may draw nothing; the cap is measured from the rows shown.
  const rowCount =
    (hostMcpServers !== undefined ? 1 : 0) +
    1 +
    ownTools.length +
    (tools && tools.inherited.length > 0 ? 1 : 0)
  return (
    <section className="space-y-3">
      <SettingsSubsectionHeader
        title={title}
        description={
          refreshing && tools?.own.length === 0 && tools.inherited.length === 0
            ? t('common.loading', 'Loading…')
            : tools && hostMcpServers && !refreshing
              ? hostMcpLine(t, toolsLine(tools, botAgentLabel(bot.agent), intlLocale), tools)
              : toolsLine(tools, botAgentLabel(bot.agent), intlLocale)
        }
      />
      <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card shadow-xs">
        <SettingsGroupScrollRows
          rowCount={rowCount}
          label={title}
          inset
          rowsClassName="divide-y divide-border"
        >
          {/* Present only from a host that serves MCP servers. */}
          {tools && hostMcpServers !== undefined ? (
            <BotHostMcpServersRow
              bot={bot}
              enabled={hostMcpServers}
              refreshing={refreshing}
              workspaceKey={tools.hostMcpWorkspaceKey ?? null}
            />
          ) : null}
          <ComposioToolRow bot={bot} />
          {ownTools.map((tool) => (
            <OwnToolRow
              key={tool.name}
              bot={bot}
              tool={tool}
              problem={view.status === 'ready' ? view.problems[tool.name] : undefined}
              checkPending={view.status === 'ready' && view.checking === true}
              onEdit={() => setEditor({ name: tool.name, open: true })}
            />
          ))}
          {tools && tools.inherited.length > 0 ? (
            <InheritedToolsRow agent={bot.agent} tools={tools.inherited} />
          ) : null}
        </SettingsGroupScrollRows>
        {view.status === 'error' ? (
          <p className="px-4 py-3 text-xs text-muted-foreground">{view.message}</p>
        ) : null}
        <AddToolRow onOpen={() => setEditor({ open: true })} />
      </div>
      <AddBotToolDialog
        bot={bot}
        name={editor.name}
        open={editor.open}
        onOpenChange={(open) => setEditor((current) => ({ ...current, open }))}
      />
    </section>
  )
}
