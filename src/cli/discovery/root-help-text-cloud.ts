// Orca Cloud's rows in `orca --help`, kept apart from upstream's root-help-text-primary.ts.

/** Under Environment Recipes. */
export const ORCA_CLOUD_ENV_HELP_LINES: readonly string[] = [
  '  cloud env show            Show the Orca Cloud environment and its builds',
  '  cloud env set-install-script Replace the Orca Cloud install script from a file',
  '  cloud env build           Build the Orca Cloud environment (--wait streams the log)',
  '  cloud env builds          List recent Orca Cloud environment builds',
  '  cloud env logs            Print or follow an Orca Cloud build log'
]

/** Its own section, right after Environment Recipes. */
export const ORCA_CLOUD_HELP_LINES: readonly string[] = [
  '',
  'Orca Cloud:',
  '  cloud whoami              Show the Orca Cloud account these credentials act as',
  '  cloud login               Save an Orca API key for the CLI',
  '  cloud workspace           List, show, create, sleep, wake, archive or delete workspaces',
  '  cloud message             Send a message to an agent in a cloud workspace',
  '  cloud messages            List or show messages sent to a cloud workspace',
  '  cloud sessions            List agent sessions in a cloud workspace',
  '  cloud projects list       List Orca Cloud projects',
  '  cloud routine             List Orca Cloud routines or run one now',
  "  secret list               List this workspace's secret names and which have a value",
  '  secret request            Ask the person for a secret this workspace needs',
  '  local-command run         Ask the person to run a command on their own computer'
]
