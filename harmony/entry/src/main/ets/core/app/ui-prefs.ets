import { i18n } from '@kit.LocalizationKit';
import { AppearanceSetting } from '../storage/settings-store';
import { AppContext } from './app-context';

export const SUPPORTED_UI_LOCALES: string[] = [
  'en',
  'zh',
  'zh-Hant',
  'ko',
  'ja',
  'es',
  'fr',
  'pt',
  'ru',
  'tr',
  'de'
];

export function resolveUiLocale(setting: string): string {
  if (setting !== 'system') {
    for (let index = 0; index < SUPPORTED_UI_LOCALES.length; index++) {
      if (SUPPORTED_UI_LOCALES[index] === setting) {
        return setting;
      }
    }
  }
  let language = '';
  try {
    language = i18n.System.getSystemLanguage();
  } catch {
    language = '';
  }
  const lower = language.toLowerCase();
  if (lower.startsWith('zh')) {
    if (lower.includes('hant') || lower.includes('tw') || lower.includes('hk') || lower.includes('mo')) {
      return 'zh-Hant';
    }
    return 'zh';
  }
  const base = lower.split('-')[0];
  for (let index = 0; index < SUPPORTED_UI_LOCALES.length; index++) {
    if (SUPPORTED_UI_LOCALES[index] === base) {
      return base;
    }
  }
  return 'en';
}

export function resolveColorScheme(appearance: AppearanceSetting): string {
  if (appearance === 'dark') {
    return 'dark';
  }
  if (appearance === 'light') {
    return 'light';
  }
  try {
    const context = AppContext.uiContext();
    if (context !== null) {
      const configuration = context.resourceManager.getConfigurationSync();
      // resourceManager.ColorMode.COLOR_MODE_DARK is 0.
      if (configuration.colorMode === 0) {
        return 'dark';
      }
    }
  } catch {
    // Fall back to light when the platform configuration is unavailable.
  }
  return 'light';
}
