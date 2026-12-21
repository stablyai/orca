/** Orca started in safe mode: plugins are off this session while saved plugin settings stay on. */
export function isPluginSafeMode(): boolean {
  return window.api?.plugins?.safeMode === true
}
