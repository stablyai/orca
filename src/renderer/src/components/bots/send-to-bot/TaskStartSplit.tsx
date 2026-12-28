// A task's start control with its attached menu part, and the menu's Send to bot…, for every task source.
import React from 'react'
import { ChevronDown } from 'lucide-react'
import { BotFaceIcon } from '@/components/icons/BotFaceIcon'
import { Button } from '@/components/ui/button'
import { ButtonGroup } from '@/components/ui/button-group'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { openSendTaskToBot, type SendTaskToBotTarget } from './send-task-to-bot-open'

/** Render only while a bot can take the task; the surface reads that once, not each row. */
export function SendToBotMenuItem({
  target,
  iconClassName = 'size-4'
}: {
  target: SendTaskToBotTarget
  iconClassName?: string
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <DropdownMenuItem onSelect={() => openSendTaskToBot(target)}>
      <BotFaceIcon className={iconClassName} />
      {t('bots.sendTask.menu', 'Send to bot…')}
    </DropdownMenuItem>
  )
}

/** `children` is the start button; without a `menu` it is all there is. Clicks stay here, since a task
 *  row opens on click. */
export function TaskStartSplit({
  children,
  menu,
  menuLabel,
  groupClassName,
  surface,
  chevronClassName = 'size-3.5',
  trigger,
  ...button
}: {
  children: React.ReactNode
  menu: React.ReactNode | null
  menuLabel?: string
  groupClassName?: string
  surface?: React.ComponentProps<typeof ButtonGroup>['surface']
  chevronClassName?: string
  /** A surface's own menu button, in place of the standard one. */
  trigger?: React.ReactElement
} & Pick<
  React.ComponentProps<typeof Button>,
  'variant' | 'size' | 'className'
>): React.JSX.Element {
  if (menu === null) {
    return <>{children}</>
  }
  return (
    <DropdownMenu modal={false}>
      <ButtonGroup className={groupClassName} surface={surface}>
        {children}
        <DropdownMenuTrigger asChild onClick={(event) => event.stopPropagation()}>
          {trigger ?? (
            <Button type="button" {...button} aria-label={menuLabel}>
              <ChevronDown className={chevronClassName} />
            </Button>
          )}
        </DropdownMenuTrigger>
      </ButtonGroup>
      <DropdownMenuContent align="end" onClick={(event) => event.stopPropagation()}>
        {menu}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
