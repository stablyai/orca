// Guards smoke screenshots and logs against this computer's real name, home path or email.
import { execFileSync } from 'node:child_process'
import { homedir, hostname } from 'node:os'

export const VISIBLE_TEXT_EXPRESSION = `[
  document.body.innerText,
  ...[...document.querySelectorAll('input, textarea')].flatMap((node) => [node.value, node.placeholder]),
  ...[...document.querySelectorAll('[title], [aria-label]')].flatMap((node) => [
    node.title,
    node.getAttribute('aria-label')
  ])
].filter(Boolean).join('\\n')`

export function realMachineStrings() {
  const names = [homedir(), hostname(), hostname().replace(/\.local$/i, '')]
  if (process.platform === 'darwin') {
    try {
      names.push(
        execFileSync('/usr/sbin/scutil', ['--get', 'ComputerName'], { encoding: 'utf8' }).trim()
      )
    } catch {
      // No friendly name set: the hostname still applies.
    }
  }
  return [...new Set(names)].filter(Boolean)
}

/** Kinds of real machine data in the page text; never the values, since the log may be shared. */
export function findMachineDataLeaks(text, machineStrings) {
  const haystack = text.toLowerCase()
  const leaks = machineStrings.some((value) => haystack.includes(value.toLowerCase()))
    ? ['this computer’s name or home path']
    : []
  const emails = text.match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g) ?? []
  if (emails.some((email) => !email.toLowerCase().endsWith('@example.com'))) {
    leaks.push('an email address')
  }
  return leaks
}
