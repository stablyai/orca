// OMP 19.8.14 launch flags from its --help and src/cli/flag-tables.ts (switches take no value).
export const OMP_LAUNCH_SWITCHES = (
  '--help -h --version -v --allow-home --continue -c --from-claude --from-codex ' +
  '--from-agy --no-session --no-tools --no-lsp --no-pty --no-judge --no-spotlight ' +
  '--offline --hide-thinking --advisor --wait-async --external-thinking --prewalk ' +
  '--no-prewalk --plan-yolo --print -p --print-thoughts --no-extensions --no-skills ' +
  '--no-rules --no-context-files --no-title --no-ui --auto-approve --yolo'
).split(' ')

// Value options whose parser leaves a dash-leading successor as another flag.
export const OMP_LAUNCH_VALUE_OPTIONS = (
  '--profile --alias --plan --preset --goal --output-schema --output-schema-mode -r ' +
  '--resume --session --restore'
).split(' ')

// Value options that consume even a dash-leading successor as their value.
export const OMP_LAUNCH_REQUIRED_VALUES = (
  '--cwd --fork --provider --model --smol --slow --prewalk-into --plan-yolo-into ' +
  '--api-key --system-prompt --system-prompt-template --append-system-prompt ' +
  '--agent-name --provider-session-id --prompt-cache-key --session-dir --session-id ' +
  '--export --resume-prefix --config --add-dir --hook --skill --extension -e ' +
  '--trusted-extension --plugin-dir --mode --max-time --warn-cost --max-cost ' +
  '--service-tier --spinner-interval --max-fps --motion --prepaint --models --tools ' +
  '--thinking --skills --only-mcp --approval-mode'
).split(' ')
