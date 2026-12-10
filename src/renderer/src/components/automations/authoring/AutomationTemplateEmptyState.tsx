import React from 'react'
import { Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { getAutomationTemplates, type AutomationTemplate } from './automation-templates'
import { AutomationAgentHint } from './AutomationAgentHint'
import { preloadAutomationsEditorDialog } from '../LazyAutomationsPageEditorDialog'

type AutomationTemplateEmptyStateProps = {
  onOpenCreate: (template?: AutomationTemplate) => void
}

export function AutomationTemplateEmptyState({
  onOpenCreate
}: AutomationTemplateEmptyStateProps): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="mx-auto grid max-w-2xl gap-2 p-4">
      <div className="px-1 pb-1 text-sm font-medium">
        {t('auto.components.automations.AutomationsPage.d207ab4c25', 'Start from a template')}
      </div>
      {getAutomationTemplates().map((template) => (
        <button
          key={template.id}
          type="button"
          onPointerEnter={preloadAutomationsEditorDialog}
          onFocus={preloadAutomationsEditorDialog}
          onClick={() => onOpenCreate(template)}
          className="rounded-md border border-border/70 bg-background px-3 py-2 text-left shadow-xs transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
          <div className="text-[11px] font-medium uppercase text-muted-foreground">
            {template.category}
          </div>
          <div className="mt-1 text-sm font-medium">{template.label}</div>
          <div className="mt-1 line-clamp-2 text-xs text-muted-foreground">
            {template.description}
          </div>
        </button>
      ))}
      <Button
        type="button"
        variant="outline"
        className="mt-1 w-full justify-start"
        onPointerEnter={preloadAutomationsEditorDialog}
        onFocus={preloadAutomationsEditorDialog}
        onClick={() => onOpenCreate()}
      >
        <Plus className="size-4" />
        {t('auto.components.automations.AutomationsPage.25060635c6', 'Add new')}
      </Button>
      <AutomationAgentHint className="px-1 pt-1" />
    </div>
  )
}
