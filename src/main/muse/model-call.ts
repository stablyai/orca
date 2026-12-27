import { POSIX_HOOK_STDIN_DRAIN_COMMAND } from '../agent-hooks/installation/scripts/hook-stdin-contract'

const fields = JSON.stringify([
  'hook_event_name',
  'session_id',
  'turn_id',
  'model',
  'cwd',
  'transcript_path'
])

// Muse puts options after messages. Stream past history and never forward arbitrary provider options.
const jq = `reduce inputs as $item ({};
  ($item[0]) as $path |
  if ($item[1] | type) == "string" and
    ((($path | length) == 1 and (${fields} | index($path[0]) != null))
      or $path == ["options", "meta.reasoning.effort"])
  then setpath($path; $item[1]) else . end)
  | select(.hook_event_name == "PreLLMCall")`

// On hosts without jq, keep the full parse inside the interpreter, off shell variables and HTTP.
const python = `import json, sys
event = json.load(sys.stdin.buffer)
if event.get("hook_event_name") != "PreLLMCall":
    sys.exit(1)
result = {k: event[k] for k in ${fields} if isinstance(event.get(k), str)}
options = event.get("options")
key = "meta.reasoning.effort"
if isinstance(options, dict) and isinstance(options.get(key), str):
    result["options"] = {key: options[key]}
print(json.dumps(result, separators=(",", ":")))`

export const museModelCallCapture = [
  'if [ "${ORCA_MUSE_MODEL_CALL:-}" = 1 ]; then',
  '  if [ -z "$ORCA_AGENT_HOOK_PORT" ] || [ -z "$ORCA_AGENT_HOOK_TOKEN" ] || [ -z "$ORCA_PANE_KEY" ]; then',
  `    ${POSIX_HOOK_STDIN_DRAIN_COMMAND}`,
  '    exit 0',
  '  fi',
  '  payload=$(if command -p -v jq >/dev/null 2>&1; then',
  `    command -p jq -nce --stream '${jq}'`,
  '  elif [ ! -x /usr/bin/sw_vers ]; then',
  // Avoid triggering the macOS developer tools installer.
  `    command -p python3 -IS -c '${python}'`,
  '  else exit 1; fi 2>/dev/null) || {',
  `    ${POSIX_HOOK_STDIN_DRAIN_COMMAND}`,
  '    exit 0',
  '  }',
  'fi'
]
