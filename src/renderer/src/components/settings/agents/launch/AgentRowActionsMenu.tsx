import { ExternalLink, MoreHorizontal } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLinkFromAnchor } from '@/lib/browser/navigation/app-http-link-open'
import { Button } from '../../../ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '../../../ui/dropdown-menu'
import { AgentCopyMenuItems, type AgentCopyCardProps } from './AgentCopyCardParts'

/** An agent card's "..." menu: its copy actions, then its docs or install page. */
export function AgentRowActionsMenu({
  label,
  homepageUrl,
  isDetected,
  onDuplicate,
  copy
}: Pick<AgentCopyCardProps, 'onDuplicate' | 'copy'> & {
  label: string
  homepageUrl: string
  isDetected: boolean
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={t('settings.agents.agentActions', '{{agent}} actions', {
            agent: label
          })}
          className="size-7 text-muted-foreground hover:text-foreground"
        >
          <MoreHorizontal className="size-3.5" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-44">
        <AgentCopyMenuItems label={label} onDuplicate={onDuplicate} copy={copy} />
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild>
          <a
            href={homepageUrl}
            target="_blank"
            onClick={openAppHttpLinkFromAnchor}
            rel="noopener noreferrer"
          >
            {isDetected
              ? t('auto.components.settings.AgentsPane.fe4d630c94', 'Docs')
              : t('auto.components.settings.AgentsPane.f95b5c79b8', 'Install')}
            <ExternalLink className="ml-auto size-3" />
          </a>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
