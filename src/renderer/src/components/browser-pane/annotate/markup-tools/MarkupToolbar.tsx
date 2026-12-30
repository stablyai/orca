import React from 'react'
import {
  ArrowUpRight,
  Circle,
  Eraser,
  Highlighter,
  Pencil,
  Redo2,
  Square,
  Trash2,
  Type,
  Undo2
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { Popover, PopoverClose, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/class-names'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import {
  MARKUP_COLORS,
  MARKUP_FONT_SIZES,
  MARKUP_WIDTHS,
  type MarkupTool
} from '../drawing/markup-drawing-model'

type ToolItem = {
  kind: MarkupTool
  icon: React.ComponentType<{ className?: string }>
  label: string
}

export function markupToolItems(t: Translate = translate): ToolItem[] {
  return [
    {
      kind: 'pen',
      icon: Pencil,
      label: t('auto.components.browser-pane.markup.tool.pen', 'Pen')
    },
    {
      kind: 'highlight',
      icon: Highlighter,
      label: t('auto.components.browser-pane.markup.tool.highlight', 'Highlighter')
    },
    {
      kind: 'arrow',
      icon: ArrowUpRight,
      label: t('auto.components.browser-pane.markup.tool.arrow', 'Arrow')
    },
    {
      kind: 'rect',
      icon: Square,
      label: t('auto.components.browser-pane.markup.tool.rect', 'Rectangle')
    },
    {
      kind: 'ellipse',
      icon: Circle,
      label: t('auto.components.browser-pane.markup.tool.ellipse', 'Ellipse')
    },
    {
      kind: 'text',
      icon: Type,
      label: t('auto.components.browser-pane.markup.tool.text', 'Text')
    },
    {
      kind: 'eraser',
      icon: Eraser,
      label: t('auto.components.browser-pane.markup.tool.eraser', 'Eraser')
    }
  ]
}

// Restoring the trigger after a fast placement would blur and discard the new text field.
export function keepMarkupTextFocus(event: Event): void {
  if (document.activeElement?.matches('[data-orca-markup-overlay] input')) {
    event.preventDefault()
  }
}

export type MarkupToolbarProps = {
  tool: MarkupTool
  onToolChange: (tool: MarkupTool) => void
  color: string
  onColorChange: (color: string) => void
  width: number
  onWidthChange: (width: number) => void
  fontSize: number
  onFontSizeChange: (fontSize: number) => void
  canUndo: boolean
  canRedo: boolean
  onUndo: () => void
  onRedo: () => void
  onClear: () => void
  /** Marks the portaled popovers and menus with their page, so Draw's keys still act inside them. */
  ownerPageId?: string
}

export const MarkupToolbar = React.memo(function MarkupToolbar({
  tool,
  onToolChange,
  color,
  onColorChange,
  width,
  onWidthChange,
  fontSize,
  onFontSizeChange,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  onClear,
  ownerPageId
}: MarkupToolbarProps) {
  const t = useTranslate()
  useUiLanguageRevision()
  return (
    <TooltipProvider>
      <div className="flex flex-wrap items-center justify-center gap-1 rounded-md border border-border bg-card/95 px-1.5 py-1 shadow-md backdrop-blur">
        {markupToolItems(t).map((item) => (
          <IconButton
            key={item.kind}
            label={item.label}
            active={tool === item.kind}
            onClick={() => onToolChange(item.kind)}
          >
            <item.icon className="size-4" />
          </IconButton>
        ))}

        <Divider />

        <Popover>
          <Tooltip>
            <TooltipTrigger asChild>
              <PopoverTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t('auto.components.browser-pane.markup.style', 'Color and thickness')}
                >
                  <span
                    className="size-4 rounded-full border border-border"
                    style={{ backgroundColor: color }}
                  />
                </Button>
              </PopoverTrigger>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              {t('auto.components.browser-pane.markup.style', 'Color and thickness')}
            </TooltipContent>
          </Tooltip>
          <PopoverContent
            side="top"
            align="start"
            className="w-auto"
            data-browser-annotate-page={ownerPageId}
          >
            <div className="flex flex-wrap gap-1 px-2 pt-2">
              {MARKUP_COLORS.map((swatch) => (
                <button
                  key={swatch}
                  type="button"
                  aria-label={swatch}
                  onClick={() => onColorChange(swatch)}
                  className={cn(
                    'size-6 rounded-full border',
                    color === swatch ? 'border-ring ring-1 ring-ring' : 'border-border'
                  )}
                  style={{ backgroundColor: swatch }}
                />
              ))}
            </div>
            <div className="mt-2 flex items-center gap-1 px-2 pb-2">
              {MARKUP_WIDTHS.map((option) => (
                <button
                  key={option}
                  type="button"
                  aria-label={t(
                    'auto.components.browser-pane.markup.widthOption',
                    '{{value0}} px',
                    { value0: option }
                  )}
                  onClick={() => onWidthChange(option)}
                  className={cn(
                    'flex h-6 flex-1 items-center justify-center rounded-sm border',
                    width === option ? 'border-ring bg-accent' : 'border-border hover:bg-accent/50'
                  )}
                >
                  <span
                    className="rounded-full bg-foreground"
                    style={{ width: option + 2, height: option + 2 }}
                  />
                </button>
              ))}
            </div>
          </PopoverContent>
        </Popover>

        <Popover>
          <Tooltip>
            <TooltipTrigger asChild>
              <PopoverTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-8 gap-1 px-2"
                  aria-label={t('auto.components.browser-pane.markup.fontSize', 'Font size')}
                >
                  <Type className="size-3.5" />
                  <span className="text-[11px] tabular-nums">{fontSize}</span>
                </Button>
              </PopoverTrigger>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              {t('auto.components.browser-pane.markup.fontSize', 'Font size')}
            </TooltipContent>
          </Tooltip>
          <PopoverContent
            side="top"
            align="start"
            className="w-auto"
            onCloseAutoFocus={keepMarkupTextFocus}
            data-browser-annotate-page={ownerPageId}
          >
            <div className="flex items-center gap-1 p-2">
              {MARKUP_FONT_SIZES.map((size) => (
                <PopoverClose
                  key={size}
                  type="button"
                  aria-label={t(
                    'auto.components.browser-pane.markup.widthOption',
                    '{{value0}} px',
                    { value0: size }
                  )}
                  onClick={() => onFontSizeChange(size)}
                  className={cn(
                    'flex h-6 min-w-7 items-center justify-center rounded-sm border px-1 text-[11px] tabular-nums',
                    fontSize === size ? 'border-ring bg-accent' : 'border-border hover:bg-accent/50'
                  )}
                >
                  {size}
                </PopoverClose>
              ))}
            </div>
          </PopoverContent>
        </Popover>

        <Divider />

        <IconButton
          label={t('auto.components.browser-pane.markup.undo', 'Undo')}
          disabled={!canUndo}
          onClick={onUndo}
        >
          <Undo2 className="size-4" />
        </IconButton>
        <IconButton
          label={t('auto.components.browser-pane.markup.redo', 'Redo')}
          disabled={!canRedo}
          onClick={onRedo}
        >
          <Redo2 className="size-4" />
        </IconButton>
        <IconButton
          label={t('auto.components.browser-pane.markup.clear', 'Clear all')}
          disabled={!canUndo && !canRedo}
          onClick={onClear}
        >
          <Trash2 className="size-4" />
        </IconButton>
      </div>
    </TooltipProvider>
  )
})

function Divider(): React.JSX.Element {
  return <span className="mx-0.5 h-5 w-px bg-border" aria-hidden />
}

type IconButtonProps = {
  label: string
  active?: boolean
  disabled?: boolean
  onClick: () => void
  children: React.ReactNode
}

function IconButton({
  label,
  active,
  disabled,
  onClick,
  children
}: IconButtonProps): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant={active ? 'default' : 'ghost'}
          size="icon-sm"
          disabled={disabled}
          aria-label={label}
          aria-pressed={active}
          onClick={onClick}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}
