import { BusinessError } from '@kit.BasicServicesKit';
import { scanBarcode, scanCore } from '@kit.ScanKit';
import { HostProfile } from '../core/model/host';
import { pairHostWithCode } from '../core/app/pairing-service';
import { parsePairingCode } from '../core/protocol/pairing';

const SCAN_CANCELLED_CODE = 1000500002;

@Component
export struct PairingPanel {
  onPaired: (host: HostProfile) => void = () => {
  };
  onCancel: () => void = () => {
  };

  @State code: string = '';
  @State busy: boolean = false;
  @State scanning: boolean = false;
  @State message: string = '';
  @State messageTone: string = 'error';

  private async submit(): Promise<void> {
    const input = this.code.trim();
    if (input.length === 0) {
      this.message = '请先粘贴桌面端的配对链接或配对码。';
      this.messageTone = 'error';
      return;
    }
    await this.pair(input);
  }

  private async pair(input: string): Promise<void> {
    if (this.busy || this.scanning) {
      return;
    }
    this.busy = true;
    this.message = '正在连接桌面端…';
    this.messageTone = 'info';
    const outcome = await pairHostWithCode(input);
    this.busy = false;
    this.message = outcome.message;
    this.messageTone = outcome.ok ? 'success' : 'error';
    if (outcome.ok && outcome.host !== undefined) {
      this.onPaired(outcome.host);
    }
  }

  private async scanAndPair(): Promise<void> {
    if (this.busy || this.scanning) {
      return;
    }
    const hostContext = this.getUIContext().getHostContext();
    if (hostContext === undefined) {
      this.message = '无法打开扫码界面：缺少页面上下文。';
      this.messageTone = 'error';
      return;
    }
    this.scanning = true;
    this.message = '';
    let rawValue = '';
    try {
      const options: scanBarcode.ScanOptions = {
        scanTypes: [scanCore.ScanType.QR_CODE],
        enableMultiMode: false,
        enableAlbum: true
      };
      const result = await scanBarcode.startScanForResult(hostContext, options);
      rawValue = result.originalValue;
    } catch (error) {
      this.scanning = false;
      const scanError = error as BusinessError;
      if (scanError.code === SCAN_CANCELLED_CODE) {
        this.message = '已取消扫码。';
        this.messageTone = 'info';
        return;
      }
      this.message = '无法启动扫码：' + (scanError.message !== undefined ? scanError.message : String(error));
      this.messageTone = 'error';
      return;
    }
    this.scanning = false;
    const scanned = rawValue.trim();
    if (scanned.length === 0) {
      this.message = '未识别到二维码内容，请重试。';
      this.messageTone = 'error';
      return;
    }
    this.code = scanned;
    if (parsePairingCode(scanned) === null) {
      this.message = '二维码不是有效的 Orca 配对码，请扫描桌面端 Settings → Mobile 中的配对二维码。';
      this.messageTone = 'error';
      return;
    }
    await this.pair(scanned);
  }

  private messageColor(): Resource {
    if (this.messageTone === 'success') {
      return $r('app.color.status_green');
    }
    if (this.messageTone === 'info') {
      return $r('app.color.text_secondary');
    }
    return $r('app.color.status_red');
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

      Text('在桌面端打开 Orca → Settings → Mobile，然后扫描二维码，或粘贴配对链接 / 配对码。系统扫码界面支持相机扫码与从相册识别二维码。')
        .fontSize(15)
        .fontColor($r('app.color.text_secondary'))
        .lineHeight(22)

      Button(this.scanning ? '正在扫码…' : '扫码配对')
        .fontSize(16)
        .fontWeight(FontWeight.Medium)
        .height(46)
        .width('100%')
        .backgroundColor($r('app.color.accent_blue'))
        .fontColor($r('app.color.on_accent'))
        .enabled(!this.busy && !this.scanning)
        .onClick(() => {
          void this.scanAndPair();
        })

      Text('或手动粘贴配对链接 / 配对码')
        .fontSize(13)
        .fontColor($r('app.color.text_muted'))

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
          .enabled(!this.busy && !this.scanning)
          .onClick(() => {
            void this.submit();
          })
        Button('清空')
          .fontSize(15)
          .height(44)
          .backgroundColor($r('app.color.bg_raised'))
          .fontColor($r('app.color.text_primary'))
          .enabled(!this.busy && !this.scanning)
          .onClick(() => {
            this.code = '';
            this.message = '';
          })
      }
      .width('100%')

      if (this.message.length > 0) {
        Text(this.message)
          .fontSize(14)
          .fontColor(this.messageColor())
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
