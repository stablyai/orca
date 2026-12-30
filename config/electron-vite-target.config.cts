import { defineConfig } from 'electron-vite'
import { createBuildModuleRecorderPlugin } from './build-plugins/build-module-recorder'
import { electronViteConfig } from '../electron.vite.config'

const target = process.env.ORCA_ELECTRON_VITE_TARGET
const { main, preload, renderer } = electronViteConfig
const modulesFile = process.env.ORCA_BUILD_MODULES_FILE
const recorder = modulesFile ? [createBuildModuleRecorderPlugin(modulesFile)] : []
const configByTarget = {
  main: { main: { ...main, plugins: [main?.plugins, recorder] } },
  preload: { preload: { ...preload, plugins: [preload?.plugins, recorder] } },
  renderer: {
    renderer: {
      ...renderer,
      plugins: [renderer?.plugins, recorder],
      worker: {
        ...renderer?.worker,
        plugins: () => [renderer?.worker?.plugins?.(), recorder]
      }
    }
  }
}

if (!target || !Object.hasOwn(configByTarget, target)) {
  throw new Error(`Invalid ORCA_ELECTRON_VITE_TARGET: ${target ?? '<unset>'}`)
}

export default defineConfig(configByTarget[target as keyof typeof configByTarget])
