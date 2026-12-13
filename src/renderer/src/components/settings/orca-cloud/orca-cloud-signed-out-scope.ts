// What each signed-out Orca Cloud pane gives once its owner signs in, in one short line. The page
// header above the notice already says what the page is, so this line names the payoff instead of
// repeating the header or the sign-in instruction (the button is the one instruction).
import type { Translate } from '@/i18n/use-translate'

export type OrcaCloudSignedOutScope =
  | 'workspaces'
  | 'secrets'
  | 'skills'
  | 'environments'
  | 'mcp'
  | 'local-commands'
  | 'agent-sign-ins'

export function orcaCloudSignedOutLine(
  scope: OrcaCloudSignedOutScope | undefined,
  t: Translate
): string {
  switch (scope) {
    case 'workspaces':
      return t(
        'settings.orcaCloud.signedOut.scope.workspaces',
        'Every cloud workspace on your team shows here once you’re signed in.'
      )
    case 'secrets':
      return t(
        'settings.orcaCloud.signedOut.scope.secrets',
        'Your team’s and your own secrets for cloud work show here once you’re signed in.'
      )
    case 'skills':
      return t(
        'settings.orcaCloud.signedOut.scope.skills',
        'Skill sync to your cloud workspaces turns on here once you’re signed in.'
      )
    case 'environments':
      return t(
        'settings.orcaCloud.signedOut.scope.environments',
        'Your team’s install scripts and builds show here once you’re signed in.'
      )
    case 'mcp':
      return t(
        'settings.orcaCloud.signedOut.scope.mcp',
        'Team and personal MCP servers for cloud work show here once you’re signed in.'
      )
    case 'local-commands':
      return t(
        'settings.orcaCloud.signedOut.scope.localCommands',
        'Commands your cloud workspaces ask to run show here once you’re signed in.'
      )
    case 'agent-sign-ins':
      return t(
        'settings.orcaCloud.signedOut.scope.agentSignIns',
        'Claude and Codex logins for every cloud workspace show here once you’re signed in.'
      )
    default:
      return t(
        'settings.orcaCloud.signedOut.scope.default',
        'Orca Cloud settings belong to your Orca account.'
      )
  }
}
