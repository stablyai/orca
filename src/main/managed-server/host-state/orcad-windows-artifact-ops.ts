import {
  ORCAD_INSTALL_COMPLETE_FILENAME,
  ORCAD_VERSION_FILENAME
} from '../../../shared/remote-runtime/orcad-distribution/orcad-artifacts'

export type OrcadWindowsArtifactOp = 'browser-driver' | 'core-hash'

export const ORCAD_WINDOWS_ARTIFACT_OPS = `
async function artifactDigest(files) {
  const hash = crypto.createHash('sha256')
  for (const file of files) {
    if (!fs.lstatSync(file).isFile()) throw new Error('Not a regular slot file: ' + file)
    for await (const chunk of fs.createReadStream(file)) hash.update(chunk)
  }
  return hash.digest('hex')
}

ops['core-hash'] = async (slot, version, browser, ...files) => {
  if (!fs.lstatSync(slot).isDirectory() ||
      !fs.lstatSync(path.join(slot, ${JSON.stringify(ORCAD_INSTALL_COMPLETE_FILENAME)})).isFile() ||
      (browser !== '-' && !fs.lstatSync(path.join(slot, browser)).isFile()) ||
      fs.readFileSync(path.join(slot, ${JSON.stringify(ORCAD_VERSION_FILENAME)}), 'utf8').trim() !== version) {
    process.exit(1)
  }
  answer('VERIFIED ' + await artifactDigest(files.map((name) => path.join(slot, name))) + '\\n')
}

ops['browser-driver'] = async (browser, receipt, sha256, staged, dest, marker, sentinel, version) => {
  if (!fs.lstatSync(path.dirname(browser)).isDirectory() ||
      !fs.lstatSync(receipt).isFile() ||
      fs.readFileSync(receipt, 'utf8').trim() !== sha256 ||
      await artifactDigest([browser]) !== sha256) {
    process.exit(1)
  }
  if (dest) {
    if (!fs.lstatSync(path.dirname(dest)).isDirectory() ||
        !fs.lstatSync(sentinel).isFile() || !fs.lstatSync(marker).isFile() ||
        fs.readFileSync(marker, 'utf8').trim() !== version) {
      process.exit(1)
    }
    if (!fs.existsSync(dest)) {
      try { fs.renameSync(staged, dest) } catch (error) {
        if (!fs.existsSync(dest)) throw error
      }
    }
  }
  answer('VERIFIED\\n')
}
`
