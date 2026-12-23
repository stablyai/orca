import type { Translate } from '@/i18n/use-translate'
import type { QuiboOnboardingStep } from './quibo-onboarding-progress'

type StepText = { label: string; title: string; description: string }

export function onboardingStepText(step: QuiboOnboardingStep, t: Translate): StepText {
  switch (step) {
    case 'welcome':
      return {
        label: t('quibo.shell.onboarding.welcomeLabel', 'Welcome'),
        title: t('quibo.shell.welcome.title', 'Welcome to Quibo'),
        description: t(
          'quibo.shell.onboarding.welcomeDescription',
          'Your tickets become agent runs on your own computers, and you approve what matters.'
        )
      }
    case 'claude':
      return {
        label: t('quibo.shell.onboarding.claudeLabel', 'Claude'),
        title: t('quibo.shell.onboarding.claudeTitle', 'Your Claude account'),
        description: t('quibo.shell.onboarding.claudeDescription', 'Agents run with this account.')
      }
    case 'organisation':
      return {
        label: t('quibo.shell.onboarding.organisationLabel', 'Organisation'),
        title: t('quibo.shell.onboarding.organisationTitle', 'Create or join an organisation'),
        description: t(
          'quibo.shell.onboarding.organisationDescription',
          'An organisation holds your tickets, agents and members.'
        )
      }
    case 'code':
      return {
        label: t('quibo.shell.onboarding.codeLabel', 'Code'),
        title: t('quibo.shell.onboarding.codeTitle', 'Connect GitHub and pick repositories'),
        description: t(
          'quibo.shell.onboarding.codeDescription',
          'Agents work in these repositories and open pull requests on GitHub.'
        )
      }
    case 'tickets':
      return {
        label: t('quibo.shell.onboarding.ticketsLabel', 'Tickets'),
        title: t('quibo.shell.onboarding.ticketsTitle', 'Connect your tickets'),
        description: t(
          'quibo.shell.onboarding.ticketsDescription',
          'Notion holds the tickets. Slack is only for chat.'
        )
      }
    case 'done':
      return {
        label: t('quibo.shell.onboarding.doneLabel', 'Done'),
        title: t('quibo.shell.onboarding.doneTitle', 'This is what is set up'),
        description: t(
          'quibo.shell.onboarding.doneDescription',
          'You can change any of it later in Settings.'
        )
      }
  }
}
