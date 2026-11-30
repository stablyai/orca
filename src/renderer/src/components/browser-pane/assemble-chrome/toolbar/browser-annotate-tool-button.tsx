import { useState } from 'react'
import { Check, Copy, Crosshair, PenTool, SquareMousePointer, Trash2 } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { GrabIntent } from '../../../../../../shared/browser/element-grab/browser-grab-types'
import { BROWSER_ANNOTATE_BUTTON_ATTRIBUTE } from '../../annotate/palette/palette-focus-and-fit'
import {
  MarkupDrawHintPopover,
  useMarkupDrawHintState
} from '../../annotate/markup-tools/markup-draw-hint-popover'
import { useBrowserAnnotateStartTool } from '../../annotate/palette/use-browser-annotate-start-tool'

/** The in-guest element picker, driving both Grab (copy) and Annotate (comment). */
export type BrowserChromeElementTools = {
  /** The intent the picker is armed for right now, or null when it is idle. */
  activeIntent: GrabIntent | null
  onStartIntent: (intent: GrabIntent) => void
  disabled: boolean
  grabShortcutLabel: string
  /** Omitted where the annotate chord isn't wired (the workspace doc preview). */
  annotateShortcutLabel?: string
  annotationCount: number
}

export type BrowserChromeMarkupTool = {
  active: boolean
  disabled: boolean
  onToggle: () => void
  /** Only the owning visible browser pane may consume the discovery hint; hidden panes misplace it and previews would spend it prematurely. */
  canShowDiscoveryHint: boolean
}

export type BrowserChromeNoteActions = {
  onCopyAll: () => void
  onClear: () => void
}

function MenuToolRow({
  icon: Icon,
  label,
  shortcut,
  checked,
  disabled,
  onSelect
}: {
  icon: LucideIcon
  label: string
  shortcut?: string
  checked?: boolean
  disabled?: boolean
  onSelect: () => void
}): React.JSX.Element {
  return (
    <DropdownMenuItem
      disabled={disabled}
      onSelect={onSelect}
      {...(checked === undefined ? {} : { role: 'menuitemcheckbox', 'aria-checked': checked })}
    >
      <Icon className="size-3.5" />
      {label}
      {/* Why trailing: a leading check column would push these icon rows out of line. */}
      <span className="ml-auto flex items-center gap-2">
        {checked ? <Check className="size-3.5 text-foreground" /> : null}
        {shortcut ? <DropdownMenuShortcut>{shortcut}</DropdownMenuShortcut> : null}
      </span>
    </DropdownMenuItem>
  )
}

/** Grab and Draw rows, shared by the annotate icon's right-click menu and each surface's ⋯ menu. */
export function BrowserAnnotateToolMenuItems({
  tools,
  markup,
  notes,
  includeAnnotate = false,
  onDraw,
  afterGrab
}: {
  /** Null where the page can't run the element picker; only Draw is offered. */
  tools: BrowserChromeElementTools | null
  markup: BrowserChromeMarkupTool
  /** Included when the annotate toolbar button itself is folded into ⋯. */
  notes?: BrowserChromeNoteActions | null
  /** Show the Annotate row too when the annotate button is folded out of the toolbar. */
  includeAnnotate?: boolean
  onDraw?: () => void
  /** A row between Grab and Draw, so menus keep the palette's Grab, Annotate, Draw order. */
  afterGrab?: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const { rememberTool } = useBrowserAnnotateStartTool()
  const annotateRow =
    afterGrab ??
    (includeAnnotate && tools ? (
      <MenuToolRow
        icon={SquareMousePointer}
        label={t('auto.components.browser.pane.BrowserPane.fc9be38f6f', 'Annotate page element')}
        shortcut={tools.annotateShortcutLabel}
        checked={tools.activeIntent === 'annotate'}
        disabled={tools.disabled}
        onSelect={() => {
          rememberTool('annotate')
          tools.onStartIntent('annotate')
        }}
      />
    ) : null)
  const showNotes = Boolean(includeAnnotate && notes && tools && tools.annotationCount > 0)
  return (
    <>
      {tools ? (
        <MenuToolRow
          icon={Crosshair}
          label={t('auto.components.browser.pane.BrowserPane.fdfc7fe0ef', 'Grab page element')}
          shortcut={tools.grabShortcutLabel}
          checked={tools.activeIntent === 'copy'}
          disabled={tools.disabled}
          onSelect={() => {
            rememberTool('copy')
            tools.onStartIntent('copy')
          }}
        />
      ) : null}
      {annotateRow}
      <MenuToolRow
        icon={PenTool}
        label={t('auto.components.browser-pane.markup.drawButton', 'Draw on screenshot')}
        checked={markup.active}
        disabled={markup.disabled}
        onSelect={() => {
          rememberTool('draw')
          ;(onDraw ?? markup.onToggle)()
        }}
      />
      {showNotes && notes ? (
        <>
          <DropdownMenuSeparator />
          <MenuToolRow
            icon={Copy}
            label={t('browser.toolbar.copyAllNotes', 'Copy all notes')}
            onSelect={notes.onCopyAll}
          />
          <MenuToolRow
            icon={Trash2}
            label={t('browser.toolbar.clearNotes', 'Clear notes')}
            onSelect={notes.onClear}
          />
        </>
      ) : null}
    </>
  )
}

/** Grab, Annotate and Draw are one mode with three flavours: click starts the chosen one, right-click offers all. */
export function BrowserAnnotateToolButton({
  tools,
  markup,
  notes,
  showTourAnchors
}: {
  tools: BrowserChromeElementTools
  markup: BrowserChromeMarkupTool
  notes?: BrowserChromeNoteActions | null
  showTourAnchors: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const [menuOpen, setMenuOpen] = useState(false)
  const { startTool, rememberTool } = useBrowserAnnotateStartTool()
  const { showHint, dismissHint } = useMarkupDrawHintState(
    markup.canShowDiscoveryHint,
    !markup.disabled && !markup.active
  )
  const annotateLabel = t(
    'auto.components.browser.pane.BrowserPane.fc9be38f6f',
    'Annotate page element'
  )

  // The entry icon stays put (pressed while on); the palette over the page shows which tool is active.
  const mode = { icon: SquareMousePointer, label: t('browser.toolbar.annotate', 'Annotate') }
  const active = markup.active || tools.activeIntent !== null
  const ModeIcon = mode.icon

  // Clicking while armed stops that tool, so the button is always the way back out.
  const onPrimary = (): void => {
    if (markup.active) {
      markup.onToggle()
    } else if (tools.activeIntent) {
      tools.onStartIntent(tools.activeIntent)
    } else if (startTool === 'draw' && !markup.disabled) {
      markup.onToggle()
    } else {
      // Settings > Browser picks the start tool; Grab is the default and covers Draw being unavailable.
      tools.onStartIntent(startTool === 'draw' ? 'copy' : startTool)
    }
  }
  const startDraw = (): void => {
    dismissHint()
    markup.onToggle()
  }
  const hasNotes = Boolean(notes) && tools.annotationCount > 0
  // A click may open any of the three tools, so the button is named for the whole mode.
  const modeLabel = t('browser.toolbar.annotateMode', 'Annotate, grab or draw')
  // The palette over the page now carries the per-tool detail, so the button names the whole mode.
  // The chord shown is the start tool's: it does what a click does. No annotate chord means none are wired (doc preview).
  const startShortcut =
    startTool === 'copy'
      ? tools.grabShortcutLabel
      : startTool === 'annotate'
        ? tools.annotateShortcutLabel
        : undefined
  const primaryTooltip = active
    ? t('browser.annotatePalette.doneTitle', 'Done (Esc)')
    : tools.annotateShortcutLabel && startShortcut
      ? t('browser.toolbar.annotateModeWithShortcut', 'Annotate, grab or draw ({{value0}})', {
          value0: startShortcut
        })
      : modeLabel

  return (
    <MarkupDrawHintPopover open={showHint} onDismiss={dismissHint} onStart={startDraw}>
      <span
        className={cn(
          'flex shrink-0 rounded-md',
          showHint && 'ring-2 ring-ring/45 ring-offset-1 ring-offset-background'
        )}
        {...(showTourAnchors
          ? { 'data-contextual-tour-target': 'browser-annotation-control' }
          : {})}
      >
        <DropdownMenu modal={false} open={menuOpen} onOpenChange={setMenuOpen}>
          {/* Why: suppress the tooltip while the menu is open — both anchor below the button and would overlap. */}
          <Tooltip open={menuOpen ? false : undefined}>
            <TooltipTrigger asChild>
              <DropdownMenuTrigger asChild>
                <Button
                  variant={active ? 'default' : 'muted-field-icon'}
                  size="icon-xs"
                  className="relative"
                  disabled={!active && tools.disabled}
                  aria-label={modeLabel}
                  aria-pressed={active}
                  {...{ [BROWSER_ANNOTATE_BUTTON_ATTRIBUTE]: '' }}
                  // Same gestures as Reload: left click runs the tool, right click opens the menu.
                  onPointerDown={(event) => {
                    if (event.button === 0) {
                      event.preventDefault()
                    }
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault()
                      onPrimary()
                    }
                  }}
                  onClick={onPrimary}
                  onContextMenu={(event) => {
                    event.preventDefault()
                    setMenuOpen(true)
                  }}
                >
                  <ModeIcon className="size-3.5" />
                  {tools.annotationCount > 0 ? (
                    <span className="pointer-events-none absolute -top-1 -right-1 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-primary px-0.5 text-3xs leading-none font-semibold text-primary-foreground ring-2 ring-background">
                      {tools.annotationCount}
                    </span>
                  ) : null}
                </Button>
              </DropdownMenuTrigger>
            </TooltipTrigger>
            <TooltipContent side="bottom" sideOffset={4}>
              {primaryTooltip}
            </TooltipContent>
          </Tooltip>
          <DropdownMenuContent align="end" className="w-64">
            <BrowserAnnotateToolMenuItems
              tools={tools}
              markup={markup}
              onDraw={startDraw}
              afterGrab={
                <MenuToolRow
                  icon={SquareMousePointer}
                  label={annotateLabel}
                  shortcut={tools.annotateShortcutLabel}
                  checked={tools.activeIntent === 'annotate'}
                  disabled={tools.disabled}
                  onSelect={() => {
                    rememberTool('annotate')
                    tools.onStartIntent('annotate')
                  }}
                />
              }
            />
            {notes && hasNotes ? (
              <>
                <DropdownMenuSeparator />
                <MenuToolRow
                  icon={Copy}
                  label={t('browser.toolbar.copyAllNotes', 'Copy all notes')}
                  onSelect={notes.onCopyAll}
                />
                <MenuToolRow
                  icon={Trash2}
                  label={t('browser.toolbar.clearNotes', 'Clear notes')}
                  onSelect={notes.onClear}
                />
              </>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      </span>
    </MarkupDrawHintPopover>
  )
}
