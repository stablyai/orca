import { CheckBoxApi } from "@a2ui/web_core/v0_9/basic_catalog";
import { Host, Toggle } from "@expo/ui/swift-ui";
import {
  labelsHidden,
  tint,
  toggleStyle,
} from "@expo/ui/swift-ui/modifiers";
import { Text, useColorScheme, View } from "react-native";
import { useCSSVariable } from "uniwind";

import { createReactComponent } from "../../adapter";

export const CheckBox = createReactComponent(CheckBoxApi, ({ props }) => {
  const colorScheme = useColorScheme();
  const [lightControlAccent, darkControlAccent] = useCSSVariable([
    "--color-a2ui-control-accent",
    "--color-a2ui-dark-control-accent",
  ]);
  const isChecked = !!props.value;
  const validationMessage = props.validationErrors?.[0];
  const accentColor = String(
    colorScheme === "dark" ? darkControlAccent : lightControlAccent,
  );

  return (
    <View className="w-full gap-1">
      <View className="min-h-11 w-full flex-row items-center justify-between">
        {props.label ? (
          <Text className="text-sm text-a2ui-text dark:text-a2ui-dark-text">
            {props.label}
          </Text>
        ) : null}
        <Host
          colorScheme={colorScheme === "dark" ? "dark" : "light"}
          matchContents
        >
          <Toggle
            isOn={isChecked}
            label={props.label}
            onIsOnChange={props.setValue}
            modifiers={[labelsHidden(), toggleStyle("switch"), tint(accentColor)]}
          />
        </Host>
      </View>
      {validationMessage ? (
        <Text className="text-xs text-a2ui-danger dark:text-a2ui-dark-danger">
          {validationMessage}
        </Text>
      ) : null}
    </View>
  );
});
