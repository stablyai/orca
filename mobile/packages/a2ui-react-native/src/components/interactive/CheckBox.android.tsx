import { CheckBoxApi } from "@a2ui/web_core/v0_9/basic_catalog";
import {
  Checkbox,
  Column,
  Text as ComposeText,
  Host,
  Row,
} from "@expo/ui/jetpack-compose";
import {
  fillMaxWidth,
  padding,
  paddingAll,
} from "@expo/ui/jetpack-compose/modifiers";
import { useColorScheme } from "react-native";
import { useCSSVariable } from "uniwind";

import { createReactComponent } from "../../adapter";

export const CheckBox = createReactComponent(CheckBoxApi, ({ props }) => {
  const colorScheme = useColorScheme();
  const [
    lightPrimary,
    darkPrimary,
    lightPrimaryText,
    darkPrimaryText,
    lightBorderStrong,
    darkBorderStrong,
    lightDanger,
    darkDanger,
  ] = useCSSVariable([
    "--color-a2ui-primary",
    "--color-a2ui-dark-primary",
    "--color-a2ui-primary-text",
    "--color-a2ui-dark-primary-text",
    "--color-a2ui-border-strong",
    "--color-a2ui-dark-border-strong",
    "--color-a2ui-danger",
    "--color-a2ui-dark-danger",
  ]);
  const isChecked = !!props.value;
  const validationMessage = props.validationErrors?.[0];
  const primary = String(colorScheme === "dark" ? darkPrimary : lightPrimary);
  const primaryText = String(
    colorScheme === "dark" ? darkPrimaryText : lightPrimaryText,
  );
  const borderStrong = String(
    colorScheme === "dark" ? darkBorderStrong : lightBorderStrong,
  );
  const danger = String(colorScheme === "dark" ? darkDanger : lightDanger);

  return (
    <Host
      matchContents
      colorScheme={colorScheme === "dark" ? "dark" : "light"}
      style={{ width: "100%" }}
    >
      <Column
        modifiers={[fillMaxWidth(), paddingAll(4)]}
        verticalArrangement={{ spacedBy: 4 }}
      >
        <Row verticalAlignment="center">
          <Checkbox
            value={isChecked}
            onCheckedChange={props.setValue}
            colors={{
              checkedColor: primary,
              uncheckedColor: validationMessage ? danger : borderStrong,
              checkmarkColor: primaryText,
            }}
          />
          {props.label ? (
            <ComposeText modifiers={[padding(8, 0, 0, 0)]}>
              {props.label}
            </ComposeText>
          ) : null}
        </Row>
        {validationMessage ? (
          <ComposeText color={danger} style={{ fontSize: 12 }}>
            {validationMessage}
          </ComposeText>
        ) : null}
      </Column>
    </Host>
  );
});
