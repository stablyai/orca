import type React from 'react'
import { Building2, Network, Plus } from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import type { QuiboAddActions } from './use-quibo-add-organisation'

/** The rail's +: the same actions as the welcome screen. */
export function QuiboAddOrganisationMenu({
  actions,
  buttonRef
}: {
  actions: QuiboAddActions
  buttonRef: React.RefObject<HTMLButtonElement | null>
}): React.JSX.Element {
  const t = useTranslate()
  const { connectOrganisation, connectComputer, setupStarted } = actions
  return (
    <DropdownMenu modal={false}>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <button
              ref={buttonRef}
              type="button"
              aria-label={t('quibo.shell.orgRail.add', 'Add organisation')}
              className="mt-1 flex size-9 items-center justify-center rounded-lg border border-dashed border-[#2f2f36] bg-transparent text-[#6e6e77] transition-colors hover:border-[#a1a1aa] hover:text-[#ececef]"
            >
              <Plus className="size-4" />
            </button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="right" sideOffset={8}>
          {t('quibo.shell.orgRail.add', 'Add organisation')}
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent side="right" align="start" sideOffset={8} className="min-w-52">
        {connectOrganisation ? (
          <DropdownMenuItem onSelect={() => connectOrganisation(buttonRef.current)}>
            <Building2 />
            {setupStarted
              ? t('quibo.shell.orgRail.continueSetup', 'Continue setup…')
              : t('quibo.shell.orgRail.addOrganisation', 'Add an organisation…')}
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem onSelect={() => connectComputer(buttonRef.current)}>
          <Network />
          {t('quibo.shell.orgRail.connectComputer', 'Connect another computer…')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
