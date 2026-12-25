import { Sparkles } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import type { AutomationTemplate } from './automation-templates'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'

type AutomationEditorDialogHeaderProps = {
  isEditing: boolean
  isCreateMode: boolean
  isSaving: boolean
  templateOpen: boolean
  templateButtonRef?: React.Ref<HTMLButtonElement>
  templates: AutomationTemplate[]
  onTemplateOpenChange: (open: boolean) => void
  onApplyTemplate: (template: AutomationTemplate) => void
}

function AutomationTemplateCard({
  template,
  onSelect
}: {
  template: AutomationTemplate
  onSelect: () => void
}): React.JSX.Element {
  return (
    <button
      type="button"
      onClick={onSelect}
      className="rounded-md border border-border/70 bg-background px-3 py-2 text-left shadow-xs transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
    >
      <div className="text-[11px] font-medium uppercase text-muted-foreground">
        {template.category}
      </div>
      <div className="mt-1 text-sm font-medium">{template.label}</div>
      <div className="mt-1 line-clamp-2 text-xs text-muted-foreground">{template.description}</div>
    </button>
  )
}

function getEditorTitle(args: { isEditing: boolean }, t: Translate = translate): string {
  if (args.isEditing) {
    return t(
      'auto.components.automations.AutomationEditorDialogHeader.17086b48ee',
      'Edit automation'
    )
  }
  return t(
    'auto.components.automations.AutomationEditorDialogHeader.4133d33862',
    'Create automation'
  )
}

export function AutomationEditorDialogHeader({
  isEditing,
  isCreateMode,
  isSaving,
  templateOpen,
  templateButtonRef,
  templates,
  onTemplateOpenChange,
  onApplyTemplate
}: AutomationEditorDialogHeaderProps): React.JSX.Element {
  const t = useTranslate()
  const title = getEditorTitle({ isEditing }, t)

  return (
    <DialogHeader>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-border/50 px-5 py-2.5 pr-12 text-left">
        <DialogTitle size="compact" className="min-w-0">
          {title}
        </DialogTitle>
        {isCreateMode ? (
          <div className="flex min-w-0 items-center gap-2">
            <Popover open={templateOpen} onOpenChange={onTemplateOpenChange}>
              <PopoverTrigger asChild>
                <Button
                  ref={templateButtonRef}
                  disabled={isSaving}
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-auto min-h-8 whitespace-normal"
                >
                  <Sparkles className="size-4" />
                  {t(
                    'auto.components.automations.AutomationEditorDialogHeader.31f9253920',
                    'Use template'
                  )}
                </Button>
              </PopoverTrigger>
              <PopoverContent align="end" className="w-96 max-w-[calc(100vw-2rem)]">
                <div className="grid max-h-[calc(var(--radix-popover-content-available-height)-2px)] gap-2 overflow-y-auto scrollbar-sleek p-3">
                  {templates.map((template) => (
                    <AutomationTemplateCard
                      key={template.id}
                      template={template}
                      onSelect={() => onApplyTemplate(template)}
                    />
                  ))}
                </div>
              </PopoverContent>
            </Popover>
          </div>
        ) : null}
      </div>
    </DialogHeader>
  )
}
