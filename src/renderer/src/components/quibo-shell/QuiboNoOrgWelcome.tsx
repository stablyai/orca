import type React from 'react'
import { useId } from 'react'
import { Building2, Network, type LucideIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { QuiboComputerOption } from './quibo-shell-types'
import type { QuiboAddActions } from './use-quibo-add-organisation'

function WelcomeAction({
  icon: Icon,
  title,
  description,
  cta,
  primary = false,
  onStart
}: {
  icon: LucideIcon
  title: string
  description: string
  cta: string
  primary?: boolean
  onStart: (trigger: HTMLElement) => void
}): React.JSX.Element {
  const descriptionId = useId()
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-3 rounded-xl border border-border bg-card px-4 py-3.5">
      <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      <div className="min-w-48 flex-1">
        <h2 className="text-sm font-semibold text-foreground">{title}</h2>
        <p id={descriptionId} className="mt-0.5 text-xs text-muted-foreground">
          {description}
        </p>
      </div>
      <Button
        type="button"
        size="sm"
        variant={primary ? 'default' : 'outline'}
        aria-describedby={descriptionId}
        onClick={(event) => onStart(event.currentTarget)}
      >
        {cta}
      </Button>
    </li>
  )
}

/** Shown when the selected computer answered and has no organisation. */
export function QuiboNoOrgWelcome({
  computer,
  actions
}: {
  computer: QuiboComputerOption
  actions: QuiboAddActions
}): React.JSX.Element {
  const t = useTranslate()
  const titleId = useId()
  const { connectOrganisation, connectComputer, setupStarted } = actions
  return (
    <section
      data-testid="quibo-no-org-welcome"
      aria-labelledby={titleId}
      className="flex min-h-0 flex-1 overflow-auto px-8 py-10 scrollbar-sleek"
    >
      <div className="m-auto w-full max-w-[640px]">
        <h1 id={titleId} className="text-xl font-semibold tracking-tight text-foreground">
          {t('quibo.shell.welcome.title', 'Welcome to Quibo')}
        </h1>
        <p className="mt-1.5 text-sm text-muted-foreground">
          {computer.isAllMachines
            ? t(
                'quibo.shell.welcome.introAllMachines',
                'None of your computers has an organisation yet. Organisations hold your tasks, agents and computers. Choose how to start.'
              )
            : t(
                'quibo.shell.welcome.intro',
                '{{computer}} has no organisation yet. Organisations hold your tasks, agents and computers. Choose how to start.',
                { computer: computer.label }
              )}
        </p>
        <ul className="mt-6 flex flex-col gap-2.5">
          {connectOrganisation ? (
            <WelcomeAction
              icon={Building2}
              title={t('quibo.shell.welcome.setupTitle', 'Set up Quibo')}
              description={t(
                'quibo.shell.welcome.setupDescription',
                'Your Claude account, an organisation, its repositories and Notion, one step at a time. You can skip any step.'
              )}
              cta={
                setupStarted
                  ? t('quibo.shell.welcome.setupContinue', 'Continue setup')
                  : t('quibo.shell.welcome.setupStart', 'Start setup')
              }
              primary
              onStart={connectOrganisation}
            />
          ) : null}
          <WelcomeAction
            icon={Network}
            title={t('quibo.shell.welcome.computerTitle', 'Connect another computer')}
            description={t(
              'quibo.shell.welcome.computerDescription',
              'Pair a computer that already runs Quibo and use its organisations. You need its access link.'
            )}
            cta={t('quibo.shell.welcome.computerAction', 'Connect computer')}
            primary={!connectOrganisation}
            onStart={connectComputer}
          />
        </ul>
        <p className="mt-5 text-xs text-muted-foreground">
          {t(
            'quibo.shell.welcome.notionNext',
            'Each organisation has its own Notion connection. You can add it once the organisation is connected.'
          )}
        </p>
        {!computer.isLocal && !computer.isAllMachines ? (
          <p className="mt-2 text-xs text-muted-foreground">
            {t(
              'quibo.shell.welcome.remoteHint',
              'To add an organisation to {{computer}}, open Quibo on that computer.',
              { computer: computer.label }
            )}
          </p>
        ) : null}
      </div>
    </section>
  )
}
