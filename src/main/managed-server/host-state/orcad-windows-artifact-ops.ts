import { ORCAD_BROWSER_DRIVER_CHECKSUM_FILENAME } from '../../../shared/remote-runtime/orcad-distribution/orcad-agent-browser-name'
import {
  ORCAD_INSTALL_COMPLETE_FILENAME,
  ORCAD_VERSION_FILENAME
} from '../../../shared/remote-runtime/orcad-distribution/orcad-artifacts'

export type OrcadWindowsArtifactOp = 'browser-driver' | 'core-hash'

export const ORCAD_WINDOWS_ARTIFACT_OPS = `
async function artifactDigest(files, metadata) {
  const hash = crypto.createHash('sha256')
  for (const file of files) {
    const stat = fs.lstatSync(file, { bigint: true })
    if (!stat.isFile()) throw new Error('Not a regular slot file: ' + file)
    if (metadata) hash.update([stat.dev, stat.ino, stat.size, stat.mode, stat.mtimeNs, stat.ctimeNs].join(':') + '\\n')
    else for await (const chunk of fs.createReadStream(file)) hash.update(chunk)
  }
  return hash.digest('hex')
}

ops['core-hash'] = async (slot, version, browser, signature, ...files) => {
  if (!fs.lstatSync(slot).isDirectory() ||
      !fs.lstatSync(path.join(slot, ${JSON.stringify(ORCAD_INSTALL_COMPLETE_FILENAME)})).isFile() ||
      (browser !== '-' && !fs.lstatSync(path.join(slot, browser)).isFile()) ||
      !fs.lstatSync(path.join(slot, ${JSON.stringify(ORCAD_VERSION_FILENAME)})).isFile() ||
      fs.readFileSync(path.join(slot, ${JSON.stringify(ORCAD_VERSION_FILENAME)}), 'utf8').trim() !== version) {
    process.exit(1)
  }
  const paths = files.map((name) => path.join(slot, name))
  const before = signature === '-' ? '' : await artifactDigest(paths, true)
  if (before && before === signature) return answer('UNCHANGED\\n')
  const digest = await artifactDigest(paths)
  if (before && before !== await artifactDigest(paths, true)) process.exit(1)
  answer('VERIFIED ' + digest + (before ? ' ' + before : '') + '\\n')
}

async function browserValid(dir, filename, required) {
  const stat = (file) => fs.lstatSync(file, { throwIfNoEntry: false })
  const browser = path.join(dir, filename)
  const receipt = path.join(dir, ${JSON.stringify(ORCAD_BROWSER_DRIVER_CHECKSUM_FILENAME)})
  if (!stat(dir)?.isDirectory() || !stat(browser)?.isFile() || !stat(receipt)?.isFile()) return false
  const sha256 = fs.readFileSync(receipt, 'utf8').trim()
  return /^[a-f0-9]{64}$/.test(sha256) && (!required || required === sha256) &&
    await artifactDigest([browser]) === sha256
}

ops['browser-driver'] = async (dest, filename, marker, sentinel, version, stage, sha256, owner, token) => {
  const slotMatches = () => fs.lstatSync(path.dirname(dest)).isDirectory() &&
    fs.lstatSync(sentinel).isFile() && fs.lstatSync(marker).isFile() &&
    fs.readFileSync(marker, 'utf8').trim() === version
  if (!slotMatches()) process.exit(1)
  if (await browserValid(dest, filename)) return answer('VERIFIED\\n')
  if (!stage) return answer('PARTIAL\\n')
  if (!await browserValid(stage, filename, sha256) || !slotMatches() ||
      fs.readFileSync(owner, 'utf8') !== token) process.exit(1)
  if (fs.lstatSync(dest, { throwIfNoEntry: false })) fs.renameSync(dest, path.join(path.dirname(stage), '.invalid'))
  fs.renameSync(stage, dest)
  answer('VERIFIED\\n')
}
`
