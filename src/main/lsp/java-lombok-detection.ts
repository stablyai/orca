export type BuildFileSnapshot = {
  name: string
  content: string
}

export type LombokJarCandidate = {
  version: string
  jarPath: string
}

const SAFE_VERSION_RE = /^[0-9]+(?:\.[0-9]+)*(?:-[0-9A-Za-z.-]+)?$/
const POM_LOMBOK_GROUP_RE = /<groupId>\s*org\.projectlombok\s*<\/groupId>/
const POM_LOMBOK_ARTIFACT_RE = /<artifactId>\s*lombok\s*<\/artifactId>/

const GRADLE_STRING_COORD_RE = /['"]org\.projectlombok:lombok(?::[^'"\s]+)?['"]/
// Named arguments can come in either order: group/name or name/group.
const GRADLE_NAMED_COORD_RE =
  /group\s*[:=]\s*['"]org\.projectlombok['"][^)\n]{0,160}?name\s*[:=]\s*['"]lombok['"]|name\s*[:=]\s*['"]lombok['"][^)\n]{0,160}?group\s*[:=]\s*['"]org\.projectlombok['"]/
const GRADLE_FREEFAIR_PLUGIN_RE = /['"]io\.freefair\.lombok(?::[^'"\s]+)?['"]/
const GRADLE_FREEFAIR_CLASSPATH_RE = /['"]io\.freefair\.gradle:lombok-plugin(?::[^'"\s]+)?['"]/

const TOML_MODULE_LOMBOK_RE = /\bmodule\s*=\s*['"]org\.projectlombok:lombok(?::[^'"\s]+)?['"]/
const TOML_GROUP_NAME_LOMBOK_RE =
  /\bgroup\s*=\s*['"]org\.projectlombok['"][^}\n]*\bname\s*=\s*['"]lombok['"]|\bname\s*=\s*['"]lombok['"][^}\n]*\bgroup\s*=\s*['"]org\.projectlombok['"]/

export function isValidLombokVersion(value: string): boolean {
  return SAFE_VERSION_RE.test(value)
}

function stripXmlComments(content: string): string {
  return content.replace(/<!--[\s\S]*?-->/g, '')
}

const GRADLE_TOKEN_RE =
  /"""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g

function stripGradleComments(content: string): string {
  return content.replace(GRADLE_TOKEN_RE, (match) =>
    match.startsWith('/*') || match.startsWith('//') ? '' : match
  )
}

function stripTomlComments(content: string): string {
  return content.replace(/^\s*#.*$/gm, '')
}

function hasPomLombok(rawContent: string): boolean {
  const content = stripXmlComments(rawContent)
  return POM_LOMBOK_GROUP_RE.test(content) && POM_LOMBOK_ARTIFACT_RE.test(content)
}

function hasGradleLombok(rawContent: string): boolean {
  const content = stripGradleComments(rawContent)
  return (
    GRADLE_STRING_COORD_RE.test(content) ||
    GRADLE_NAMED_COORD_RE.test(content) ||
    GRADLE_FREEFAIR_PLUGIN_RE.test(content) ||
    GRADLE_FREEFAIR_CLASSPATH_RE.test(content)
  )
}

function hasTomlLombok(rawContent: string): boolean {
  const content = stripTomlComments(rawContent)
  for (const line of content.split(/\r?\n/)) {
    const clean = line.replace(/\s+#.*$/, '')
    if (
      GRADLE_STRING_COORD_RE.test(clean) ||
      GRADLE_FREEFAIR_PLUGIN_RE.test(clean) ||
      GRADLE_FREEFAIR_CLASSPATH_RE.test(clean) ||
      TOML_MODULE_LOMBOK_RE.test(clean) ||
      TOML_GROUP_NAME_LOMBOK_RE.test(clean)
    ) {
      return true
    }
  }
  return false
}

export function detectLombokUsage(files: readonly BuildFileSnapshot[]): boolean {
  for (const file of files) {
    const lower = file.name.toLowerCase()
    if (lower === 'pom.xml') {
      if (hasPomLombok(file.content)) {
        return true
      }
      continue
    }
    if (lower.endsWith('.toml')) {
      if (hasTomlLombok(file.content)) {
        return true
      }
      continue
    }
    if (hasGradleLombok(file.content)) {
      return true
    }
  }
  return false
}

function splitVersion(version: string): { core: number[]; prerelease: string | null } {
  const dashIndex = version.indexOf('-')
  const corePart = dashIndex === -1 ? version : version.slice(0, dashIndex)
  const prerelease = dashIndex === -1 ? null : version.slice(dashIndex + 1)
  const core = corePart.split('.').map((segment) => Number.parseInt(segment, 10) || 0)
  return { core, prerelease }
}

export function compareLombokVersions(a: string, b: string): number {
  const parsedA = splitVersion(a)
  const parsedB = splitVersion(b)
  const maxLen = Math.max(parsedA.core.length, parsedB.core.length)
  for (let i = 0; i < maxLen; i++) {
    const diff = (parsedA.core[i] ?? 0) - (parsedB.core[i] ?? 0)
    if (diff !== 0) {
      return diff
    }
  }
  if (parsedA.prerelease === parsedB.prerelease) {
    return 0
  }
  if (parsedA.prerelease === null) {
    return 1
  }
  if (parsedB.prerelease === null) {
    return -1
  }
  return parsedA.prerelease.localeCompare(parsedB.prerelease)
}

export function sortLombokCandidatesNewestFirst<T extends LombokJarCandidate>(
  candidates: readonly T[]
): T[] {
  return [...candidates].sort((a, b) => compareLombokVersions(b.version, a.version))
}

export function withLombokAgentArg(
  args: readonly string[],
  lombokJarPath: string | null
): string[] {
  if (!lombokJarPath) {
    return [...args]
  }
  return [...args, `--jvm-arg=-javaagent:${lombokJarPath}`]
}
