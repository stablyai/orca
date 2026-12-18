const fs = require('node:fs')
const path = require('node:path')
const { IOSConfig, withDangerousMod, withXcodeProject } = require('expo/config-plugins')

// Why: Xcode's App Intents metadata processor only reads the app target, not CocoaPods libraries, so
// the Shortcuts actions are copied into it. Their store stays in the OrcaShortcuts pod, which the
// copied file imports. The mascots draw the bot picker's icons without React Native.
const MODULE = path.join(__dirname, '..', 'modules', 'orca-shortcuts', 'app-target')
const MASCOTS = path.join(__dirname, '..', 'assets', 'bot-mascots')
const SOURCES = ['OrcaAppIntents.swift']
const RESOURCES = ['Localizable.xcstrings']

function mascotFiles() {
  return fs
    .readdirSync(MASCOTS)
    .filter((file) => file.endsWith('.webp'))
    .map((file) => ({ from: path.join(MASCOTS, file), name: `OrcaBotMascot-${file}` }))
}

function copies() {
  return [
    ...SOURCES.map((name) => ({ from: path.join(MODULE, name), name, source: true })),
    ...RESOURCES.map((name) => ({ from: path.join(MODULE, name), name, source: false })),
    ...mascotFiles().map((file) => ({ ...file, source: false }))
  ]
}

function withAppIntentFiles(config) {
  return withDangerousMod(config, [
    'ios',
    (cfg) => {
      const { platformProjectRoot, projectName } = cfg.modRequest
      for (const { from, name } of copies()) {
        fs.copyFileSync(from, path.join(platformProjectRoot, projectName, name))
      }
      return cfg
    }
  ])
}

function withAppIntentBuildFiles(config) {
  return withXcodeProject(config, (cfg) => {
    const project = cfg.modResults
    const { projectName } = cfg.modRequest
    for (const { name, source } of copies()) {
      const filepath = `${projectName}/${name}`
      if (project.hasFile(filepath)) {
        continue
      }
      if (source) {
        IOSConfig.XcodeUtils.addBuildSourceFileToGroup({
          filepath,
          groupName: projectName,
          project
        })
      } else {
        IOSConfig.XcodeUtils.addResourceFileToGroup({
          filepath,
          groupName: projectName,
          isBuildFile: true,
          project
        })
      }
    }
    return cfg
  })
}

module.exports = function withIosAppIntents(config) {
  return withAppIntentBuildFiles(withAppIntentFiles(config))
}
