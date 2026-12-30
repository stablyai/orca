const { execFileSync } = require('node:child_process')
const { copyFileSync, renameSync } = require('node:fs')
const { dirname, join } = require('node:path')

const name = 'Orca Terminal Preview'

exports.configure = (config) => {
  config.productName = name
  config.protocols = []
  config.mac.fileAssociations = []
  Object.assign(config.extraMetadata, {
    productName: name,
    main: './out/main/terminal-preview.cjs'
  })
  config.mac.extraResources.push({ from: 'native/terminal-preview/shell', to: 'terminal-preview' })

  // The ad hoc workflow checks both archive names and the exact app it verifies after packaging.
  const arm = process.arch === 'arm64'
  config.mac.artifactName = arm ? 'Orca-${version}-arm64-mac.${ext}' : 'Orca-${version}-mac.${ext}'
  config.afterAllArtifactBuild = ({ outDir }) => {
    const folder = join(outDir, arm ? 'mac-arm64' : 'mac')
    renameSync(join(folder, `${name}.app`), join(folder, 'Orca.app'))
    return []
  }
}

exports.prepare = () => {
  copyFileSync(join(__dirname, 'main.cjs'), join(__dirname, '../../out/main/terminal-preview.cjs'))
}

exports.stage = (runtime, arch) => {
  const dir = dirname(runtime)
  const { HOME, PATH, TMPDIR, DEVELOPER_DIR, SDKROOT } = process.env
  execFileSync('/usr/bin/python3', [join(__dirname, 'build.py'), dir, arch], {
    env: { HOME, PATH, TMPDIR, DEVELOPER_DIR, SDKROOT, LANG: 'en_US.UTF-8' },
    stdio: 'inherit',
    timeout: 20 * 60_000
  })
  return join(dir, 'resident.dylib')
}
