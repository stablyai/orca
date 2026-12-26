// expo-modules-core ships two web adapters that always throw: requireNativeViewManager has no
// registry on web, and requireNativeModule only returns its empty object when window is
// undefined. @expo/ui calls both at module scope — requireNativeView('ExpoUI', 'SlotView') and
// requireNativeModule('ExpoUI') — and the vendored A2UI catalog's platform-split components reach
// them, so one web chunk importing @expo/ui would fail every module in its graph. The placeholders
// keep those graphs evaluable; Metro resolves the platform files, untouched.
const VIEW_STUB_NAMESPACE = 'web-native-adapters-view-stub'
const MODULE_STUB_NAMESPACE = 'web-native-adapters-module-stub'

export const webNativeAdaptersPlugin = {
  name: 'web-native-adapters',
  setup(build) {
    build.onResolve({ filter: /[\\/]NativeViewManagerAdapter$/ }, () => ({
      path: VIEW_STUB_NAMESPACE,
      namespace: VIEW_STUB_NAMESPACE
    }))
    build.onLoad({ filter: /.*/, namespace: VIEW_STUB_NAMESPACE }, () => ({
      contents: [
        'export function requireNativeViewManager() {',
        '  return function NativeViewManagerPlaceholder(props) {',
        '    return props.children;',
        '  };',
        '}'
      ].join('\n'),
      loader: 'js'
    }))
    build.onResolve({ filter: /[\\/]requireNativeModule(\.web)?$/ }, () => ({
      path: MODULE_STUB_NAMESPACE,
      namespace: MODULE_STUB_NAMESPACE
    }))
    build.onLoad({ filter: /.*/, namespace: MODULE_STUB_NAMESPACE }, () => ({
      // The real file's SSR path applied to web: an optional lookup, then an empty object.
      contents: [
        'export function requireOptionalNativeModule(moduleName) {',
        "  if (typeof globalThis.ExpoDomWebView === 'object' && globalThis?.expo?.modules != null) {",
        '    return globalThis.expo?.modules?.[moduleName] ?? null;',
        '  }',
        '  return null;',
        '}',
        'export function requireNativeModule(moduleName) {',
        '  return requireOptionalNativeModule(moduleName) ?? {};',
        '}'
      ].join('\n'),
      loader: 'js'
    }))
  }
}
