import { join } from 'node:path'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import type { SpeechModelDownloadFile } from '#shared/speech/speech-types'
import { hostGlibcVersion } from '../../node-runtime/linux-libc-probe'

const RELEASE = 'https://github.com/kyutai-labs/pocket-tts/releases/download/v4.0.2'

export type ReadAloudEngine = {
  archive: SpeechModelDownloadFile
  /** The program inside the archive. */
  member: string
  executableSha256: string
}

type EngineBuild = {
  target: string
  archiveBytes: number
  archiveSha256: string
  executableSha256: string
}

// The x64 "-v2" builds run on CPUs without AVX2 at the same speed.
const BUILDS: Record<string, EngineBuild | undefined> = {
  'darwin-arm64': {
    target: 'aarch64-apple-darwin',
    archiveBytes: 7_684_672,
    archiveSha256: '49136e651701f95d086f34de2c92e3708df884bd5c9607f3f56bfef786c77ba2',
    executableSha256: 'a4d91551ba8307b374eef271cff641d720ce707509a10a8640d22fe84ffc27a8'
  },
  'darwin-x64': {
    target: 'x86_64-apple-darwin',
    archiveBytes: 8_357_299,
    archiveSha256: 'b981df4ecf249652e045f746dd025d5412c5e58aa18c50e3a936b5d1e50a4a6b',
    executableSha256: '6fdd00641cebd39559893bff8375114062eae179652b010a2e79534ef2c07921'
  },
  'linux-arm64': {
    target: 'aarch64-unknown-linux-gnu',
    archiveBytes: 8_163_113,
    archiveSha256: 'ca370c546733156a4eefddab9755f0e10579f899cd43eafd966335b786f5445a',
    executableSha256: '1bb6de3a97be75d57ef1864c6c87dd58f1648043139480fec918947da595c200'
  },
  'linux-x64': {
    target: 'x86_64-unknown-linux-gnu-v2',
    archiveBytes: 8_591_422,
    archiveSha256: '825da96074cbf78d6e387c6be4987531358ab31374cf8fe0c9dc89a2115f58ad',
    executableSha256: 'fff0c56a43a15a8eeb80aed05007944969be43fd717f76408aac4630836a3835'
  },
  'win32-x64': {
    target: 'x86_64-pc-windows-msvc-v2',
    archiveBytes: 7_865_558,
    archiveSha256: '90d8edeeac6a8e9855045f43c10a9f46b980d687b8931c09062b287f2aeb97f7',
    executableSha256: '76f7ce5a9721bcabb9301f72df861e25afc1aadf40cb205cbe123082350279e3'
  }
}

/** Programs run from the user's own folder: on Windows, voices can be kept where other accounts can write. */
export function readAloudEngineDir(): string {
  return join(getAppEnvironment().getPath('userData'), 'read-aloud-engine')
}

/** The Pocket TTS build for this computer, or null when Kyutai publishes none that runs here. */
export function readAloudEngine(): ReadAloudEngine | null {
  const build = BUILDS[`${process.platform}-${process.arch}`]
  // The Linux builds need glibc 2.34.
  const missesGlibc = process.platform === 'linux' && (hostGlibcVersion()?.minor ?? 0) < 34
  if (!build || missesGlibc) {
    return null
  }
  const folder = `pocket-tts-4.0.1-${build.target}`
  const isWindows = process.platform === 'win32'
  const name = `${folder}.${isWindows ? 'zip' : 'tar.gz'}`
  return {
    archive: {
      name,
      url: `${RELEASE}/${name}`,
      sizeBytes: build.archiveBytes,
      sha256: build.archiveSha256
    },
    member: `${folder}/pocket-tts${isWindows ? '.exe' : ''}`,
    executableSha256: build.executableSha256
  }
}
