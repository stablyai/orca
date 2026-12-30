import { createRequire } from 'node:module'
import type { Plugin } from 'vite'

const darkBuildSwitches: {
  darkBuildMarkers: () => { fileName: string; text: string }[]
} = createRequire(import.meta.url)('../dark-build-switches.cjs')

/** Marks a dark switched-on build so packaging refuses it. */
export function createDarkBuildMarkerPlugin(): Plugin {
  return {
    name: 'orca-dark-build-marker',
    generateBundle() {
      for (const marker of darkBuildSwitches.darkBuildMarkers()) {
        this.emitFile({ type: 'asset', fileName: marker.fileName, source: marker.text })
      }
    }
  }
}
