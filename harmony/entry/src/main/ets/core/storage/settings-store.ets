import { ConfigurationConstant } from '@kit.AbilityKit';
import { AppContext } from '../app/app-context';

export type AppearanceSetting = 'system' | 'light' | 'dark';

export interface AppSettings {
  appearance: AppearanceSetting;
  uiLanguage: string;
}

const APPEARANCE_KEY = 'settings.appearance';
const UI_LANGUAGE_KEY = 'settings.uiLanguage';

function parseAppearance(value: string): AppearanceSetting {
  if (value === 'light' || value === 'dark' || value === 'system') {
    return value;
  }
  return 'system';
}

export function loadSettings(): AppSettings {
  const prefs = AppContext.prefs();
  if (prefs === null) {
    return { appearance: 'system', uiLanguage: 'system' };
  }
  let appearance: string = 'system';
  let language: string = 'system';
  try {
    const rawAppearance = prefs.getSync(APPEARANCE_KEY, 'system');
    if (typeof rawAppearance === 'string') {
      appearance = rawAppearance;
    }
    const rawLanguage = prefs.getSync(UI_LANGUAGE_KEY, 'system');
    if (typeof rawLanguage === 'string') {
      language = rawLanguage;
    }
  } catch (error) {
    console.info('[orca] failed to read settings: ' + String(error));
  }
  return {
    appearance: parseAppearance(appearance),
    uiLanguage: language
  };
}

export function applyAppearance(setting: AppearanceSetting): void {
  const context = AppContext.uiContext();
  if (context === null) {
    return;
  }
  let mode = ConfigurationConstant.ColorMode.COLOR_MODE_NOT_SET;
  if (setting === 'light') {
    mode = ConfigurationConstant.ColorMode.COLOR_MODE_LIGHT;
  } else if (setting === 'dark') {
    mode = ConfigurationConstant.ColorMode.COLOR_MODE_DARK;
  }
  try {
    context.getApplicationContext().setColorMode(mode);
  } catch (error) {
    console.info('[orca] failed to set color mode: ' + String(error));
  }
}

export function saveAppearance(setting: AppearanceSetting): void {
  const prefs = AppContext.prefs();
  if (prefs !== null) {
    try {
      prefs.putSync(APPEARANCE_KEY, setting);
      prefs.flushSync();
    } catch (error) {
      console.info('[orca] failed to save appearance: ' + String(error));
    }
  }
  applyAppearance(setting);
}

export function saveUiLanguage(language: string): void {
  const prefs = AppContext.prefs();
  if (prefs === null) {
    return;
  }
  try {
    prefs.putSync(UI_LANGUAGE_KEY, language);
    prefs.flushSync();
  } catch (error) {
    console.info('[orca] failed to save language: ' + String(error));
  }
}
