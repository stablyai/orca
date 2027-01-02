import React from 'react'
import { Star } from 'lucide-react'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import { useTranslate } from '@/i18n/use-translate'

type AgentDefaultContextMenuProps = {
  children: React.ReactNode
  isDefault: boolean
  onSetDefault?: () => void
}

export function AgentIconLabel({
  icon,
  label
}: {
  icon: React.ReactNode
  label: string
}): React.JSX.Element {
  return (
    <span className="inline-flex min-w-0 flex-1 items-center gap-1.5">
      <span className="inline-flex size-3.5 shrink-0 items-center justify-center [&_img]:size-3.5 [&_svg]:size-3.5!">
        {icon}
      </span>
      <span className="truncate leading-none">{label}</span>
    </span>
  )
}

export function AgentDefaultContextMenu({
  children,
  isDefault,
  onSetDefault
}: AgentDefaultContextMenuProps): React.ReactNode {
  const t = useTranslate()
  const [open, setOpen] = React.useState(false)
  if (!onSetDefault) {
    // Unmounting an open menu skips onOpenChange; reset so a remount is not marked open.
    if (open) {
      setOpen(false)
    }
    return children
  }
  return (
    <ContextMenu onOpenChange={setOpen}>
      {/* Row highlight follows focus, which moves into the menu; this marker keeps the row lit. */}
      <ContextMenuTrigger asChild data-context-menu-open={open || undefined}>
        {children}
      </ContextMenuTrigger>
      <ContextMenuContent
        className="z-[70]"
        // Why: hovered menu rows beneath take focus; that must not dismiss this menu.
        onFocusOutside={(event) => event.preventDefault()}
      >
        <ContextMenuItem onSelect={onSetDefault} disabled={isDefault}>
          <Star className="size-3.5" />
          {isDefault
            ? t('auto.components.agent.AgentCombobox.1b0d6965fa', 'Current default')
            : t('auto.components.agent.AgentCombobox.9c6b59fe58', 'Set as default')}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}
