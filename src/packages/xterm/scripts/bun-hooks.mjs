const HOOK = /^(\s*)\/\/ #bun: (.*)$/
const HOOK_INSTEAD_OF_NEXT = /^(\s*)\/\/ #bun-next: (.*)$/

/** Turns the `// #bun:` comments of an xterm source file into code; see "Bun hooks" in the README. */
export function enableBunHooks(source, file) {
  const lines = source.split('\n')
  const enabled = []
  for (let index = 0; index < lines.length; index += 1) {
    const instead = HOOK_INSTEAD_OF_NEXT.exec(lines[index])
    const hook = instead ?? HOOK.exec(lines[index])
    if (!hook && lines[index].includes('#bun')) {
      throw new Error(`${file}:${index + 1}: unreadable #bun hook`)
    }
    enabled.push(hook ? hook[1] + hook[2] : lines[index])
    if (instead) {
      index += 1
    }
  }
  return enabled.join('\n')
}
