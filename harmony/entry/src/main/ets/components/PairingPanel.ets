import { HostProfile } from '../core/model/host';
import { pairHostWithCode } from '../core/app/pairing-service';

@Component
export struct PairingPanel {
  onPaired: (host: HostProfile) => void = () => {
  };
  onCancel: () => void = () => {
  };

  @State code: string = '';
  @State busy: boolean = false;
  @State message: string = '';
  @State messageOk: boolean = false;

  private async submit(): Promise<void> {
    if (this.busy) {
      return;
    }
    const input = this.code.trim();
    if (input.length === 0) {
      this.message = '请先粘贴桌面端的配对链接或配对码。';
      this.messageOk = false;
      return;
    }
    this.busy = true;
    this.message = '正在连接桌面端…';
    this.messageOk = false;
    const outcome = await pairHostWithCode(input);
    this.busy = false;
    this.message = outcome.message;
    this.messageOk = outcome.ok;
    if (outcome.ok && outcome.host !== undefined) {
      this.onPaired(outcome.host);
    }
  }

  build() {
    Column({ space: 16 }) {
      Row() {
        Button('返回')
          .fontSize(14)
          .backgroundColor(Color.Transparent)
          .fontColor($r('app.color.text_secondary'))
          .onClick(() => {
            this.onCancel();
          })
        Text('配对电脑')
          .fontSize(24)
          .fontWeight(FontWeight.Bold)
          .fontColor($r('app.color.text_primary'))
          .margin({ left: 8 })
      }
      .width('100%')

      Text('在桌面端打开 Orca → Settings → Mobile，然后用 Orca Harmony 扫描二维码，或粘贴配对链接 / 配对码。')
        .fontSize(15)
        .fontColor($r('app.color.text_secondary'))
        .lineHeight(22)

      TextArea({
        placeholder: '粘贴配对链接 (orca://pair?code=...) 或配对码',
        text: this.code
      })
        .fontSize(14)
        .fontColor($r('app.color.text_primary'))
        .placeholderColor($r('app.color.text_muted'))
        .backgroundColor($r('app.color.bg_raised'))
        .borderRadius(10)
        .padding(12)
        .height(148)
        .width('100%')
        .onChange((value: string) => {
          this.code = value;
        })

      Row({ space: 12 }) {
        Button(this.busy ? '连接中…' : '连接')
          .fontSize(16)
          .fontWeight(FontWeight.Medium)
          .height(44)
          .backgroundColor($r('app.color.accent_blue'))
          .fontColor($r('app.color.on_accent'))
          .enabled(!this.busy)
          .onClick(() => {
            void this.submit();
          })
        Button('清空')
          .fontSize(15)
          .height(44)
          .backgroundColor($r('app.color.bg_raised'))
          .fontColor($r('app.color.text_primary'))
          .enabled(!this.busy)
          .onClick(() => {
            this.code = '';
            this.message = '';
          })
      }
      .width('100%')

      if (this.message.length > 0) {
        Text(this.message)
          .fontSize(14)
          .fontColor(this.messageOk ? $r('app.color.status_green') : $r('app.color.status_red'))
          .width('100%')
          .lineHeight(20)
      }

      Text('当前版本仅支持直连（局域网 / Tailscale）。Orca Relay 与推送通知将在后续版本提供。')
        .fontSize(13)
        .fontColor($r('app.color.text_muted'))
        .lineHeight(20)
        .width('100%')
    }
    .padding(32)
    .width('100%')
    .height('100%')
    .alignItems(HorizontalAlign.Start)
    .backgroundColor($r('app.color.bg_base'))
  }
}
