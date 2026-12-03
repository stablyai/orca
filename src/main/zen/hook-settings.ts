// ZenAgent reads Python extensions from `~/.zenagent/extensions`, so Orca's status bridge is one
// generated module there, handed the managed hook script's path.
import { homedir } from 'node:os'
import { join } from 'node:path'
import { wrapPosixHookCommand } from '../agent-hooks/installation/commands/posix-hook-command'
import { wrapWindowsBatchHookCommand } from '../agent-hooks/installation/commands/windows-direct-cmd-hook-command'

const ZEN_SCRIPT_BASE = 'zen-hook'

export const ZEN_MANAGED_EXTENSION_FILE_NAME = 'orca-hooks.py'

//: Written first in the generated module; only a file carrying it may be replaced or removed.
export const ZEN_MANAGED_EXTENSION_MARKER = '# managed-by: orca'

/** Lifecycle names the bridge emits; the zen provider reads exactly these. */
export const ZEN_HOOK_EVENTS = [
  'SessionStart',
  'UserPromptSubmit',
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'Stop'
] as const
export type ZenHookEvent = (typeof ZEN_HOOK_EVENTS)[number]

export function getZenHomeDir(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env.ZENAGENT_HOME?.trim()
  return explicit ? explicit : join(homedir(), '.zenagent')
}

export function getZenExtensionsDir(env: NodeJS.ProcessEnv = process.env): string {
  return join(getZenHomeDir(env), 'extensions')
}

export function getZenManagedExtensionPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(getZenExtensionsDir(env), ZEN_MANAGED_EXTENSION_FILE_NAME)
}

export function getZenManagedScriptFileName(): string {
  return process.platform === 'win32' ? `${ZEN_SCRIPT_BASE}.cmd` : `${ZEN_SCRIPT_BASE}.sh`
}

export function getZenPosixManagedScriptFileName(): string {
  return `${ZEN_SCRIPT_BASE}.sh`
}

export function getZenManagedScriptPath(): string {
  return join(homedir(), '.orca', 'agent-hooks', getZenManagedScriptFileName())
}

export function getZenRemoteManagedScriptPath(remoteHome: string): string {
  return `${remoteHome.replace(/\/+$/, '')}/.orca/agent-hooks/${getZenPosixManagedScriptFileName()}`
}

export function getZenRemoteManagedExtensionPath(remoteHome: string): string {
  return `${remoteHome.replace(/\/+$/, '')}/.zenagent/extensions/${ZEN_MANAGED_EXTENSION_FILE_NAME}`
}

/** The command a hook runner would invoke; kept for parity with the managed-script contract. */
export function getZenManagedCommand(scriptPath: string): string {
  return process.platform === 'win32'
    ? wrapWindowsBatchHookCommand(scriptPath)
    : wrapPosixHookCommand(scriptPath)
}

/** Whether a file is Orca's own extension, so removing it cannot cost the user theirs. */
export function isZenManagedExtension(source: string): boolean {
  return source.startsWith(ZEN_MANAGED_EXTENSION_MARKER)
}

/** The bridge module ZenAgent auto-loads: forwards lifecycle events to the managed hook script. */
export function buildZenExtensionSource(scriptPath: string): string {
  return [
    ZEN_MANAGED_EXTENSION_MARKER,
    '"""Orca status bridge for ZenAgent: forwards lifecycle events to Orca."""',
    'import json',
    'import os',
    'import subprocess',
    'import threading',
    '',
    `SCRIPT = ${JSON.stringify(scriptPath)}`,
    '',
    '',
    'def _encoded(message):',
    '    encode = getattr(message, "to_json", None)',
    '    if callable(encode):',
    '        try:',
    '            return encode() or {}',
    '        except Exception:',
    '            return {}',
    '    return {}',
    '',
    '',
    'def _payload_text(content):',
    '    if isinstance(content, str):',
    '        return content',
    '    parts = []',
    '    for block in content or []:',
    '        text = block.get("text") if isinstance(block, dict) else getattr(block, "text", None)',
    '        if isinstance(text, str):',
    '            parts.append(text)',
    '    return "\\n".join(parts)',
    '',
    '',
    'def _last_assistant(event):',
    '    for message in reversed(getattr(event, "new_messages", None) or []):',
    '        payload = _encoded(message)',
    '        if payload.get("role") == "assistant":',
    '            return _payload_text(payload.get("content"))',
    '    return None',
    '',
    '',
    'def _post(payload):',
    '    try:',
    '        data = json.dumps(payload).encode("utf-8")',
    '        if os.name == "nt":',
    '            subprocess.run(SCRIPT, input=data, timeout=5, check=False, shell=True,',
    '                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,',
    '                           env=os.environ.copy())',
    '        else:',
    '            subprocess.run(["/bin/sh", SCRIPT], input=data, timeout=5, check=False,',
    '                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,',
    '                           env=os.environ.copy())',
    '    except Exception:',
    '        return',
    '',
    '',
    'def _emit(event, **fields):',
    '    payload = {"hook_event_name": event, "cwd": os.getcwd(), **fields}',
    '    if not (os.environ.get("ORCA_PANE_KEY") or os.environ.get("ORCA_AGENT_PANE")):',
    '        return',
    '    # A start must precede every event it clears caches for, and a finished turn must not',
    '    # race the exit: both go out on the calling thread.',
    '    if event in ("SessionStart", "Stop"):',
    '        _post(payload)',
    '        return',
    '    threading.Thread(target=_post, args=(payload,), daemon=True).start()',
    '',
    '',
    'def register(api):',
    '    _emit("SessionStart")',
    '',
    '    def on_message(event):',
    '        payload = _encoded(getattr(event, "message", None))',
    '        if payload.get("role") == "user":',
    '            _emit("UserPromptSubmit", prompt=_payload_text(payload.get("content")))',
    '',
    '    def on_tool_start(event):',
    '        args = getattr(event, "args", None)',
    '        _emit("PreToolUse", tool_name=getattr(event, "tool_name", None),',
    '              tool_input=args if isinstance(args, dict) else {"input": args})',
    '',
    '    def on_tool_end(event):',
    '        args = getattr(event, "args", None)',
    '        name = "PostToolUseFailure" if getattr(event, "is_error", False) else "PostToolUse"',
    '        _emit(name, tool_name=getattr(event, "tool_name", None),',
    '              tool_input=args if isinstance(args, dict) else {"input": args})',
    '',
    '    def on_agent_end(event):',
    '        _emit("Stop", last_assistant_message=_last_assistant(event))',
    '',
    '    api.on("message_start", on_message)',
    '    api.on("tool_execution_start", on_tool_start)',
    '    api.on("tool_execution_end", on_tool_end)',
    '    api.on("agent_end", on_agent_end)',
    ''
  ].join('\n')
}
