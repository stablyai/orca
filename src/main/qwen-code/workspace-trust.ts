import { realpathSync } from 'node:fs'
import { join } from 'node:path'
import { parse, type ParseError } from 'jsonc-parser'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import { editJsoncPath } from '../../shared/json/jsonc-edit'
import { splitByteOrderMark } from '../../shared/text/byte-order-mark'
import { writeHooksJson } from '../agent-hooks/installation/configuration/hooks-json-write'
import { readObservedFileSync } from '../filesystem/file-content-observation'
import { withTrustDirectory } from '../qoder/workspace-trust'
import { agentHomeDirIn } from '../../shared/app-profiles/app-profile-homes'
import { qwenTrustConfigDir } from './qwen-config-dir'
import { isPlainRecord } from '../../shared/validation/plain-record'

/** text is null when the file does not exist. */
type JsoncObjectFile = { text: string | null; config: Record<string, unknown> }

// Qwen strips comments before parsing; absence reads as an empty object, unreadable or invalid as null.
function readJsoncObject(path: string): JsoncObjectFile | null {
  let raw: string
  try {
    raw = readObservedFileSync(path, 'utf8')
  } catch (error) {
    return isDefinitiveAbsence(error) ? { text: null, config: {} } : null
  }
  const errors: ParseError[] = []
  const config: unknown = parse(splitByteOrderMark(raw).text, errors)
  return errors.length === 0 && isPlainRecord(config) ? { text: raw, config } : null
}

/**
 * Trust a workspace for Qwen Code 1.0 (permissions.trustDirectories).
 * Synchronous like the Qoder writer, so concurrent launches and Orca's Qwen hook install cannot interleave a read-modify-write.
 */
export function markQwenWorkspaceTrusted(
  workspacePath: string,
  env: Record<string, string | undefined>,
  home: string
): void {
  let canonicalPath = workspacePath
  try {
    canonicalPath = realpathSync.native(workspacePath)
  } catch {
    // Missing paths retain their supplied spelling.
  }
  // Upstream's Qwen 1.0 rule; with none of its variables set, an app profile's own Qwen folder.
  const configDir =
    env.QWEN_CONFIG_DIR || env.QWEN_CLI_HOME || env.QWEN_HOME
      ? qwenTrustConfigDir(env, home)
      : agentHomeDirIn(home, 'QWEN_HOME', '.qwen')
  const settingsPath = join(configDir, 'settings.json')
  const settings = readJsoncObject(settingsPath)
  const updated = settings && withTrustDirectory(settings.config, canonicalPath)
  if (!settings || !updated || updated === settings.config) {
    return
  }
  // Edit the original text so user comments and formatting survive.
  const text = settings.text ?? ''
  writeHooksJson(settingsPath, settings.config, {
    serialized: editJsoncPath(text, ['permissions', 'trustDirectories', -1], canonicalPath, {
      isArrayInsertion: true
    }),
    defaultMode: 0o600
  })
}
