import { Palette, Pipette } from 'lucide-react'
import {
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import { ColorPicker } from '@/components/ui/color-picker'
import { useTranslate } from '@/i18n/use-translate'
import {
  WORKSPACE_ROW_COLOR_PRESETS,
  normalizeWorkspaceRowColor,
  type WorkspaceRowColorPresetId
} from '../../../../../../shared/workspace/appearance/workspace-row-color'

const NONE_VALUE = 'none'

function ColorDot({ color }: { color: string }): React.JSX.Element {
  return (
    <span
      aria-hidden
      className="size-3 shrink-0 rounded-full border border-border/60"
      style={{ backgroundColor: color }}
    />
  )
}

/** Row color: the badge color presets, the badge custom-hex picker, and None. */
export function WorktreeRowColorSubMenu({
  rowColor,
  disabled,
  onSelectColor
}: {
  rowColor: string | undefined
  disabled: boolean
  onSelectColor: (color: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const current = normalizeWorkspaceRowColor(rowColor)
  const isPreset = WORKSPACE_ROW_COLOR_PRESETS.some((preset) => preset.color === current)
  const presetLabels: Record<WorkspaceRowColorPresetId, string> = {
    red: t('components.sidebar.WorktreeContextMenu.rowColorRed', 'Red'),
    orange: t('components.sidebar.WorktreeContextMenu.rowColorOrange', 'Orange'),
    yellow: t('components.sidebar.WorktreeContextMenu.rowColorYellow', 'Yellow'),
    green: t('components.sidebar.WorktreeContextMenu.rowColorGreen', 'Green'),
    teal: t('components.sidebar.WorktreeContextMenu.rowColorTeal', 'Teal'),
    purple: t('components.sidebar.WorktreeContextMenu.rowColorPurple', 'Purple'),
    pink: t('components.sidebar.WorktreeContextMenu.rowColorPink', 'Pink')
  }
  const customLabel = t('components.sidebar.WorktreeContextMenu.rowColorCustom', 'Custom…')
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger disabled={disabled}>
        <Palette className="size-3.5" />
        {t('components.sidebar.WorktreeContextMenu.rowColor', 'Row Color')}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent>
        <DropdownMenuRadioGroup
          value={current ?? NONE_VALUE}
          onValueChange={(value) => onSelectColor(value === NONE_VALUE ? '' : value)}
        >
          <DropdownMenuRadioItem value={NONE_VALUE} disabled={disabled}>
            {t('components.sidebar.WorktreeContextMenu.rowColorNone', 'None')}
          </DropdownMenuRadioItem>
          {WORKSPACE_ROW_COLOR_PRESETS.map((preset) => (
            <DropdownMenuRadioItem key={preset.id} value={preset.color} disabled={disabled}>
              <ColorDot color={preset.color} />
              {presetLabels[preset.id]}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <ColorPicker
          value={current ?? WORKSPACE_ROW_COLOR_PRESETS[0].color}
          onChange={onSelectColor}
          selected={Boolean(current) && !isPreset}
          insideMenu
          label={t(
            'components.sidebar.WorktreeContextMenu.rowColorCustomLabel',
            'Custom row color'
          )}
          trigger={
            // Keeps the menu open so the picker can anchor to this item.
            <DropdownMenuItem disabled={disabled} onSelect={(event) => event.preventDefault()}>
              {current && !isPreset ? (
                <ColorDot color={current} />
              ) : (
                <Pipette className="size-3.5" />
              )}
              {current && !isPreset ? (
                <span className="font-mono text-xs uppercase">{current}</span>
              ) : (
                customLabel
              )}
            </DropdownMenuItem>
          }
        />
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}
