import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { compareCodeUnits } from '../../../../src/shared/remote-runtime/orcad-distribution/orcad-artifacts.ts'
import {
  ORCAD_WEB_CLIENT_DIR,
  ORCAD_WEB_CLIENT_FILES,
  orcadWebClientFilenames
} from '../../../../src/shared/remote-runtime/orcad-distribution/orcad-web-client-artifacts.ts'
import { readOrcadMobileWebAssetFilenames } from './orcad-mobile-web-bundle.mjs'

const { assertNoDarkOutputOfOffSwitches } = createRequire(import.meta.url)(
  '../../../dark-build-switches.cjs'
)

const ROOT = join(import.meta.dirname, '../../../..')
const RENDERER_DIR = join(ROOT, 'out', 'renderer')

/** Copies the files the desktop serves as the paired browser client; test builds without a renderer skip it. */
export function stageOrcadWebClient(outputDir, rendererDir = RENDERER_DIR) {
  const filesPath = join(rendererDir, '.orca-web-client-files.json')
  if (!existsSync(filesPath)) {
    console.log(`[orcad] no ${filesPath}; building without the paired browser client`)
    return
  }
  // The release template refuses the variable itself.
  assertNoDarkOutputOfOffSwitches([rendererDir])
  const filesText = readFileSync(filesPath, 'utf8')
  const prefix = `${ORCAD_WEB_CLIENT_DIR}/`
  for (const filename of orcadWebClientFilenames(filesText)) {
    const destination = join(outputDir, ...filename.split('/'))
    mkdirSync(dirname(destination), { recursive: true })
    copyFileSync(join(rendererDir, ...filename.slice(prefix.length).split('/')), destination)
  }
}

/** Every page asset a package ships, in install-hash order: the phone page, then the browser client when built. */
export function readOrcadPageAssetFilenames(packageDir) {
  const filesPath = join(packageDir, ...ORCAD_WEB_CLIENT_FILES.split('/'))
  const webClient = existsSync(filesPath)
    ? orcadWebClientFilenames(readFileSync(filesPath, 'utf8'))
    : []
  return [...readOrcadMobileWebAssetFilenames(packageDir), ...webClient].sort(compareCodeUnits)
}
