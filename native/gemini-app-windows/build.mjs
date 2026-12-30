import { existsSync, mkdirSync, readdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../..', import.meta.url))
const windowsDirectory = process.env.WINDIR ?? 'C:\\Windows'
const compilerCandidates = [
  join(windowsDirectory, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
  join(windowsDirectory, 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe')
]
if (process.platform !== 'win32') {
  throw new Error('The Gemini App UI Automation helper can only be built on Windows.')
}
const compiler = compilerCandidates.find((candidate) => existsSync(candidate))
if (!compiler) {
  throw new Error('The .NET Framework C# compiler (csc.exe) is required to build the Gemini App helper.')
}

function findFrameworkReference(name) {
  const gacRoot = join(windowsDirectory, 'Microsoft.NET', 'assembly', 'GAC_MSIL', name)
  if (existsSync(gacRoot)) {
    for (const version of readdirSync(gacRoot).sort().reverse()) {
      const candidate = join(gacRoot, version, `${name}.dll`)
      if (existsSync(candidate)) return candidate
    }
  }
  throw new Error(`Required .NET Framework reference assembly ${name}.dll was not found.`)
}

const nativeDirectory = join(root, 'native', 'gemini-app-windows')
const outputDirectory = join(nativeDirectory, '.build')
const outputPath = join(outputDirectory, 'orca-gemini-app.exe')
mkdirSync(outputDirectory, { recursive: true })
const result = spawnSync(
  compiler,
  [
    '/nologo',
    '/target:exe',
    '/platform:anycpu',
    '/optimize+',
    `/out:${outputPath}`,
    `/reference:${findFrameworkReference('UIAutomationClient')}`,
    `/reference:${findFrameworkReference('UIAutomationTypes')}`,
    '/reference:System.Web.Extensions.dll',
    join(nativeDirectory, 'Program.cs')
  ],
  { cwd: root, stdio: 'inherit' }
)
if (result.error) throw result.error
if (result.status !== 0) {
  throw new Error(`Gemini App helper compilation failed with exit code ${result.status}.`)
}
