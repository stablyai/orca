import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';

export class AppContext {
  private static abilityContext: common.UIAbilityContext | null = null;
  private static store: preferences.Preferences | null = null;

  static init(context: common.UIAbilityContext): void {
    AppContext.abilityContext = context;
    try {
      AppContext.store = preferences.getPreferencesSync(context, { name: 'orca' });
    } catch (error) {
      console.info('[orca] failed to open preferences: ' + String(error));
      AppContext.store = null;
    }
  }

  static hasContext(): boolean {
    return AppContext.abilityContext !== null;
  }

  static uiContext(): common.UIAbilityContext | null {
    return AppContext.abilityContext;
  }

  static filesDir(): string {
    return AppContext.abilityContext !== null ? AppContext.abilityContext.filesDir : '';
  }

  static cacheDir(): string {
    return AppContext.abilityContext !== null ? AppContext.abilityContext.cacheDir : '';
  }

  static prefs(): preferences.Preferences | null {
    return AppContext.store;
  }
}
