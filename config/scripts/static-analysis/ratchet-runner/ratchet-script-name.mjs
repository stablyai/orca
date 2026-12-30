import path from 'node:path'

/** Ratchet scripts live here, at any depth. */
export const RATCHET_SCRIPTS_DIR = 'config/scripts'
const RATCHET_SCRIPT = /^check-.+-ratchets?\.mjs$/

export function isRatchetScript(name) {
  return RATCHET_SCRIPT.test(path.basename(name))
}

/** `max-lines` for `check-max-lines-ratchet.mjs`, `max-lines-ratchet` or `max-lines`. */
export function ratchetName(script) {
  return path.basename(script, '.mjs').replace(/^check[-:]|-ratchets?$/g, '')
}
