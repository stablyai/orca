import type { ComponentProps } from 'react'
import { Download, Loader2 } from 'lucide-react'
import { BundledSkillReplaceHint } from '@/components/skills/setup/BundledSkillReplaceHint'
import { Button } from '@/components/ui/button'
import type { BundledSkillInstallActionState } from '@/hooks/skills/installation/use-bundled-skill-install-action'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { bundledSkillSetupActionLabel } from '@/lib/skills/presentation/bundled-skill-setup-copy'

function buttonLabel(
  args: {
    action: BundledSkillInstallActionState
    installing: boolean
    installed: boolean
    installLabel: string
  },
  t: Translate
): string {
  const { action } = args
  if (args.installing) {
    return t('auto.components.settings.AgentSkillSetupPanel.installing', 'Installing...')
  }
  if (action.kind === 'replace') {
    return t(
      'auto.components.settings.AgentSkillSetupPanel.replaceWithOrcaCopy',
      'Replace with Orca’s'
    )
  }
  if (action.kind === 'run' && action.changes) {
    return bundledSkillSetupActionLabel(action.changes, t)
  }
  return args.installed
    ? t('auto.components.settings.AgentSkillSetupPanel.updateLabel', 'Update')
    : args.installLabel
}

/** Install, Update or Replace, whichever the host's plan asks for. */
export function BundledSkillInstallButton({
  action,
  installing,
  installed,
  ready,
  disabled = false,
  installLabel,
  size,
  variant,
  className,
  onInstall
}: {
  action: BundledSkillInstallActionState
  installing: boolean
  installed: boolean
  /** False while the host the agents run on is unknown. */
  ready: boolean
  disabled?: boolean
  /** The label while the skill is not installed. */
  installLabel: string
  size: 'xs' | 'sm'
  variant: ComponentProps<typeof Button>['variant']
  className?: string
  onInstall: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const iconSize = size === 'xs' ? 'size-3' : 'size-3.5'
  return (
    <BundledSkillReplaceHint action={action} replacing={!installing && action.kind === 'replace'}>
      <Button
        type="button"
        variant={variant}
        size={size}
        className={className}
        onClick={onInstall}
        disabled={disabled || installing || !ready || action.kind === 'loading'}
      >
        {installing ? (
          <Loader2 className={cn(iconSize, 'animate-spin')} />
        ) : (
          <Download className={iconSize} />
        )}
        {buttonLabel({ action, installing, installed, installLabel }, t)}
      </Button>
    </BundledSkillReplaceHint>
  )
}
