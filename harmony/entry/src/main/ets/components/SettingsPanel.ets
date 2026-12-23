import { AppearanceSetting, AppSettings } from '../core/storage/settings-store';
import { formatSelfTestResults, runSelfTests, SelfTestResult } from '../core/selftest';

interface LanguageOption {
  code: string;
  label: string;
}

const LANGUAGE_OPTIONS: LanguageOption[] = [
  { code: 'system', label: '跟随系统' },
  { code: 'en', label: 'English' },
  { code: 'zh', label: '简体中文' },
  { code: 'zh-Hant', label: '繁體中文' },
  { code: 'ja', label: '日本語' },
  { code: 'ko', label: '한국어' },
  { code: 'es', label: 'Español' },
  { code: 'fr', label: 'Français' },
  { code: 'pt', label: 'Português' },
  { code: 'ru', label: 'Русский' },
  { code: 'tr', label: 'Türkçe' },
  { code: 'de', label: 'Deutsch' }
];

@Component
export struct SettingsPanel {
  @Prop settings: AppSettings = { appearance: 'system', uiLanguage: 'system' };
  onAppearanceChange: (appearance: AppearanceSetting) => void = () => {
  };
  onLanguageChange: (language: string) => void = () => {
  };
  onBack: () => void = () => {
  };

  @State diagnostics: string = '';
  @State diagnosticsOk: boolean = true;

  private appearanceLabel(value: AppearanceSetting): string {
    if (value === 'light') {
      return '浅色';
    }
    if (value === 'dark') {
      return '深色';
    }
    return '跟随系统';
  }

  build() {
    Scroll() {
      Column({ space: 20 }) {
        Row() {
          Button('返回')
            .fontSize(14)
            .backgroundColor(Color.Transparent)
            .fontColor($r('app.color.text_secondary'))
            .onClick(() => {
              this.onBack();
            })
          Text('设置')
            .fontSize(24)
            .fontWeight(FontWeight.Bold)
            .fontColor($r('app.color.text_primary'))
            .margin({ left: 8 })
        }
        .width('100%')

        Column({ space: 10 }) {
          Text('外观')
            .fontSize(16)
            .fontWeight(FontWeight.Medium)
            .fontColor($r('app.color.text_primary'))
          Row({ space: 10 }) {
            ForEach(['system', 'light', 'dark'], (option: string) => {
              Button(this.appearanceLabel(option as AppearanceSetting))
                .fontSize(14)
                .height(38)
                .backgroundColor(
                  this.settings.appearance === option
                    ? $r('app.color.accent_blue')
                    : $r('app.color.bg_raised')
                )
                .fontColor(
                  this.settings.appearance === option
                    ? $r('app.color.on_accent')
                    : $r('app.color.text_primary')
                )
                .onClick(() => {
                  this.onAppearanceChange(option as AppearanceSetting);
                })
            }, (option: string) => option)
          }
        }
        .alignItems(HorizontalAlign.Start)
        .width('100%')

        Column({ space: 10 }) {
          Text('界面语言')
            .fontSize(16)
            .fontWeight(FontWeight.Medium)
            .fontColor($r('app.color.text_primary'))
          Flex({ wrap: FlexWrap.Wrap }) {
            ForEach(LANGUAGE_OPTIONS, (option: LanguageOption) => {
              Button(option.label)
                .fontSize(14)
                .height(36)
                .margin({ right: 8, bottom: 8 })
                .backgroundColor(
                  this.settings.uiLanguage === option.code
                    ? $r('app.color.accent_blue')
                    : $r('app.color.bg_raised')
                )
                .fontColor(
                  this.settings.uiLanguage === option.code
                    ? $r('app.color.on_accent')
                    : $r('app.color.text_primary')
                )
                .onClick(() => {
                  this.onLanguageChange(option.code);
                })
            }, (option: LanguageOption) => option.code)
          }
        }
        .alignItems(HorizontalAlign.Start)
        .width('100%')

        Column({ space: 10 }) {
          Text('关于')
            .fontSize(16)
            .fontWeight(FontWeight.Medium)
            .fontColor($r('app.color.text_primary'))
          Text('Orca Harmony 0.1.0 (MVP)')
            .fontSize(14)
            .fontColor($r('app.color.text_secondary'))
          Text('移动协议 v3 · Bridge 协议 v1 · Web Bundle schema v1')
            .fontSize(14)
            .fontColor($r('app.color.text_secondary'))
          Text('平板优先的 Orca 客户端。宿主页面由桌面端 Orca 提供，经端到端加密通道传送到本设备。')
            .fontSize(14)
            .fontColor($r('app.color.text_muted'))
            .lineHeight(20)
        }
        .alignItems(HorizontalAlign.Start)
        .width('100%')

        Column({ space: 10 }) {
          Text('诊断')
            .fontSize(16)
            .fontWeight(FontWeight.Medium)
            .fontColor($r('app.color.text_primary'))
          Button('运行内建自检')
            .fontSize(14)
            .height(38)
            .backgroundColor($r('app.color.bg_raised'))
            .fontColor($r('app.color.text_primary'))
            .onClick(() => {
              const results: SelfTestResult[] = runSelfTests();
              this.diagnostics = formatSelfTestResults(results);
              let failed = false;
              for (let index = 0; index < results.length; index++) {
                if (!results[index].passed) {
                  failed = true;
                }
              }
              this.diagnosticsOk = !failed;
            })
          if (this.diagnostics.length > 0) {
            Text(this.diagnostics)
              .fontSize(12)
              .fontColor(this.diagnosticsOk ? $r('app.color.status_green') : $r('app.color.status_red'))
              .lineHeight(18)
          }
        }
        .alignItems(HorizontalAlign.Start)
        .width('100%')
      }
      .padding(32)
      .width('100%')
      .alignItems(HorizontalAlign.Start)
    }
    .width('100%')
    .height('100%')
    .backgroundColor($r('app.color.bg_base'))
    .align(Alignment.Top)
  }
}
