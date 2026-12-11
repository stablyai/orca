import { Check, Pencil, Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList
} from '@/components/ui/command'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  PICKER_ROW_SUBTITLE_CLASS,
  PICKER_ROW_TITLE_CLASS
} from '@/components/new-workspace/type-ahead/type-ahead-combobox-styles'
import type { SparsePreset } from '../../../../shared/worktree/create-types'

type SparsePresetChooserProps = {
  presets: SparsePreset[]
  selectedPresetId: string | null
  onSelect: (preset: SparsePreset) => void
  onSelectFull: () => void
  onEdit: (preset: SparsePreset) => void
  onNew: () => void
  compact?: boolean
}

export function SparsePresetChooser({
  presets,
  selectedPresetId,
  onSelect,
  onSelectFull,
  onEdit,
  onNew,
  compact = false
}: SparsePresetChooserProps): React.JSX.Element {
  const t = useTranslate()
  const fullLabel = compact
    ? t('sparsePreset.fullShort', 'Full')
    : t('sparsePreset.fullCheckout', 'Full checkout')
  return (
    <Command
      defaultValue={selectedPresetId ? `preset:${selectedPresetId}` : 'full'}
      className="max-h-[min(var(--radix-popover-content-available-height),24rem)]"
    >
      <CommandInput
        variant="picker"
        placeholder={t('sparsePreset.search', 'Find a preset…')}
        aria-label={t('sparsePreset.search', 'Find a preset…')}
      />
      <CommandList className="max-h-[248px] min-h-0 flex-1 scroll-py-1">
        <CommandEmpty>{t('sparsePreset.noMatches', 'No matching presets.')}</CommandEmpty>
        <CommandGroup>
          <CommandItem
            value="full"
            keywords={[fullLabel, t('sparsePreset.fullCheckout', 'Full checkout')]}
            onSelect={onSelectFull}
            selection="palette"
            density="picker"
          >
            <Check className={cn('size-3.5 shrink-0', selectedPresetId && 'opacity-0')} />
            <div className="min-w-0 flex-1">
              <div className={PICKER_ROW_TITLE_CLASS}>{fullLabel}</div>
              <div className={PICKER_ROW_SUBTITLE_CLASS}>
                {t('sparsePreset.allFiles', 'All repository files')}
              </div>
            </div>
          </CommandItem>
          {presets.map((preset) => (
            <CommandItem
              key={preset.id}
              value={`preset:${preset.id}`}
              keywords={[preset.name, ...preset.directories]}
              onSelect={() => onSelect(preset)}
              selection="palette"
              density="picker"
            >
              <Check
                className={cn('size-3.5 shrink-0', selectedPresetId !== preset.id && 'opacity-0')}
              />
              <div className="min-w-0 flex-1">
                <div className={PICKER_ROW_TITLE_CLASS}>{preset.name}</div>
                <div className={PICKER_ROW_SUBTITLE_CLASS}>{preset.directories.join(', ')}</div>
              </div>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label={t('sparsePreset.editNamed', 'Edit {{name}}', {
                      name: preset.name
                    })}
                    onClick={(event) => {
                      event.stopPropagation()
                      onEdit(preset)
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.stopPropagation()
                      }
                    }}
                  >
                    <Pencil />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>
                  {t('sparsePreset.editNamed', 'Edit {{name}}', { name: preset.name })}
                </TooltipContent>
              </Tooltip>
            </CommandItem>
          ))}
        </CommandGroup>
      </CommandList>
      <div className="shrink-0 border-t border-border p-1">
        <button
          type="button"
          className="flex h-7 w-full items-center gap-2 rounded-md pr-1 pl-1.5 text-left text-[13px] leading-4 outline-none hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent focus-visible:text-accent-foreground [&_svg]:size-3.5 [&_svg]:shrink-0"
          onClick={onNew}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.stopPropagation()
            }
          }}
        >
          <Plus />
          {t('auto.components.sparse.SparseCheckoutPresetSelect.c4ac80151d', 'New preset')}
        </button>
      </div>
    </Command>
  )
}
